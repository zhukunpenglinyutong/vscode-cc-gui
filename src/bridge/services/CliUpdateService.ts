import { get } from 'https';
import { setTimeout as delay } from 'timers/promises';
import { isRuntimeProvider, type RuntimeProviderId } from '../../cli/cliTools';
import { CodexHomebrew, codexUpgradeRunning, type Cask } from './CodexHomebrew';
import { isRecord } from './fileUndoPlan';

const packages = new Map<RuntimeProviderId, string>([
  ['codex', '@openai/codex'], ['kimi', '@moonshot-ai/kimi-code'], ['opencode', 'opencode-ai'],
  ['pi', '@earendil-works/pi-coding-agent'], ['omp', '@oh-my-pi/pi-coding-agent'],
  ['dsh', '@deepseek-ai/dsh'], ['minimax', '@minimax-ai/code'],
]);

export function supportsUpdates(id: unknown): id is RuntimeProviderId {
  return typeof id === 'string' && isRuntimeProvider(id) && packages.has(id);
}

export function stableVersion(value: unknown): value is string {
  return typeof value === 'string' && /^\d{1,9}\.\d{1,9}\.\d{1,9}$/.test(value);
}

function newer(version: string, current: string) {
  const [a, b, c] = version.split('.').map(Number);
  const [x, y, z] = current.split('.').map(Number);
  return (a - x || b - y || c - z) > 0;
}

// Use public metadata only. No npm process, user credentials, custom
// registries or project settings are needed for a read-only version check.
function registryLatest(name: string): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    const request = get('https://registry.npmjs.org/' + encodeURIComponent(name) + '/latest', response => {
      let body = '';
      response.setEncoding('utf8');
      response.on('error', reject);
      response.on('data', (chunk: string) => {
        if (body.length + chunk.length > 512 * 1024) response.destroy(new Error('large_response'));
        else body += chunk;
      });
      response.on('end', () => {
        if (response.statusCode !== 200 || !response.complete) return resolve(undefined);
        try {
          const data: unknown = JSON.parse(body);
          resolve(isRecord(data) && data.name === name && typeof data.version === 'string' ? data.version : undefined);
        } catch { resolve(undefined); }
      });
    });
    const timeout = setTimeout(() => request.destroy(new Error('registry_timeout')), 12_000);
    request.once('close', () => clearTimeout(timeout));
    request.once('error', reject);
  });
}

type Probe = (id: RuntimeProviderId) => Promise<{ version: string; path?: string } | undefined>;
export interface UpdateOffer {
  result: { currentVersion: string; latestVersion: string; updateAvailable: boolean; homebrew: boolean };
  source?: Cask;
}
type Progress = 'installing' | 'verifying';
type Outcome = { status: 'busy' | 'failed' | 'changed' | 'cancelled' } | { status: 'updated'; version: string };
type Cache = { expires: number; latest?: string; identity: string };
let pending = false;

export class CliUpdateService {
  private readonly cache = new Map<RuntimeProviderId, Cache>();
  private readonly checking = new Map<RuntimeProviderId, Promise<UpdateOffer | undefined>>();

  constructor(private readonly probe: Probe, private readonly brew = new CodexHomebrew(),
    private readonly lookup = registryLatest) {}

  async check(id: RuntimeProviderId, manual: boolean) {
    const name = packages.get(id);
    if (!name) return;
    const request = this.checking.get(id);
    if (request) return request;
    const next = this.query(id, name, manual);
    this.checking.set(id, next);
    try { return await next; }
    finally { this.checking.delete(id); }
  }

  private async query(id: RuntimeProviderId, name: string, manual: boolean): Promise<UpdateOffer | undefined> {
    const local = await this.probe(id);
    if (!local || !stableVersion(local.version) || (id === 'kimi' && newer('2.0.0', local.version))) return;
    const currentVersion = local.version;
    const source = id === 'codex' && local.path ? this.brew.identify(local.path, currentVersion) : undefined;
    const identity = source ? source.prefix + '/' + source.fingerprint : name;
    const cache = this.cache.get(id);
    let latest = cache?.latest;
    if (manual || !cache || cache.identity !== identity || Date.now() >= cache.expires) {
      const release = await (source ? this.brew.latest(source, currentVersion, true) : this.lookup(name))
        .catch(() => undefined);
      latest = stableVersion(release) ? release
        : release && /^\d{1,9}\.\d{1,9}\.\d{1,9}-[0-9A-Za-z.-]{1,64}$/.test(release) ? '' : undefined;
      this.cache.set(id, { identity, latest, expires: Date.now() + (latest === undefined ? 15 : 360) * 60_000 });
    }
    if (latest === undefined) return;
    const latestVersion = latest || currentVersion;
    const updateAvailable = newer(latestVersion, currentVersion);
    return { result: { currentVersion, latestVersion, updateAvailable, homebrew: !!source }, source };
  }

  async install(offer: UpdateOffer, confirm: () => Promise<boolean>, owns: () => boolean,
    busy: () => boolean, progress: (stage: Progress) => void): Promise<Outcome> {
    const { result, source } = offer;
    const { currentVersion, latestVersion } = result;
    if (!owns() || !source || !result.updateAvailable || !result.homebrew) return { status: 'changed' };
    if (pending || codexUpgradeRunning()) return { status: 'busy' };
    pending = true;
    try {
      if (!await confirm() || !owns()) return { status: 'cancelled' };
      const deadline = Date.now() + 120_000;
      while (busy()) {
        if (!owns()) return { status: 'changed' };
        if (Date.now() >= deadline) return { status: 'busy' };
        await delay(200);
      }
      if (!await this.verify(source, currentVersion, latestVersion, true) || !owns()) return { status: 'changed' };
      progress('installing');
      await this.brew.fetch(source, currentVersion);
      if (!owns() || !await this.verify(source, currentVersion, latestVersion, false) || !owns()) return { status: 'changed' };
      // There must be no await between this final busy check and taking
      // the swap guard. A new turn during download keeps its original CLI.
      if (busy()) return { status: 'busy' };
      await this.brew.upgrade(source, currentVersion);
      progress('verifying');
      const after = await this.probe('codex');
      if (after?.path && after.version === latestVersion
        && this.brew.identify(after.path, after.version)?.prefix === source.prefix) {
        return { status: 'updated', version: latestVersion };
      }
      return { status: 'failed' };
    } catch {
      // Raw registry responses, CLI stdout and Homebrew diagnostics can contain private data.
      return { status: 'failed' };
    } finally {
      pending = false;
      this.cache.delete('codex');
    }
  }

  private async verify(source: Cask, installed: string, latest: string, refresh: boolean) {
    if (!this.brew.matches(source, installed)) return false;
    const local = await this.probe('codex');
    if (!local?.path || local.version !== installed
      || this.brew.identify(local.path, installed)?.prefix !== source.prefix) return false;
    const catalog = await this.brew.latest(source, installed, refresh);
    if (!stableVersion(catalog)) throw new Error('invalid_catalog');
    return catalog === latest;
  }
}
