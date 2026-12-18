import { spawn } from 'child_process';
import { accessSync, constants, lstatSync, realpathSync, statSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { join, sep } from 'path';
import { isRecord } from './fileUndoPlan';

export interface Cask {
  prefix: string;
  target: string;
  program: string;
  fingerprint: string;
}

function executable(file: string) {
  const stat = statSync(file, { bigint: true });
  if (!stat.isFile()) throw new Error('invalid_program');
  accessSync(file, constants.X_OK);
  return [stat.dev, stat.ino, stat.ctimeNs].join('.');
}

function inspect(prefix: string, version: string): Cask | undefined {
  const link = join(prefix, 'bin/codex');
  try {
    if (realpathSync(prefix) !== prefix || !lstatSync(link).isSymbolicLink()) return;
    const target = realpathSync(link);
    const program = realpathSync(join(prefix, 'bin/brew'));
    if (!target.startsWith(join(prefix, 'Caskroom/codex', version) + sep)
      || ![join(prefix, 'bin/brew'), join(prefix, 'Homebrew/bin/brew')].includes(program)) return;
    return { prefix, target, program, fingerprint: executable(target) + '/' + executable(program) };
  } catch {
    // Inaccessible, broken or partial installs are never upgrade candidates.
  }
}

type Action = 'outdated' | 'info' | 'fetch' | 'upgrade';
const limits = { outdated: 20_000, info: 20_000, fetch: 600_000, upgrade: 300_000 };
let swapping = false;
export function codexUpgradeRunning() { return swapping; }

// Brew cannot roll back a swap interrupted by a signal. A timeout reports
// failure but the launch guard stays up until the installer actually exits.
function run(source: Cask, action: Action): Promise<string> {
  const { prefix, program } = source;
  const args = [action, ...(action === 'info' ? ['--json=v2'] : []), '--cask', 'codex'];
  const env: NodeJS.ProcessEnv = {
    HOME: homedir(), TMPDIR: tmpdir(), PATH: join(prefix, 'bin') + ':/usr/bin:/bin:/usr/sbin:/sbin',
    HOMEBREW_NO_ANALYTICS: '1', HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_INSTALL_CLEANUP: '1',
  };
  if (action === 'outdated') env.HOMEBREW_FORCE_API_AUTO_UPDATE = '1';
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { cwd: prefix, env, stdio: ['ignore', action === 'info' ? 'pipe' : 'ignore', 'ignore'] });
    if (action === 'upgrade') swapping = true;
    let output = '';
    const fail = () => {
      if (action !== 'upgrade') child.kill('SIGKILL');
      reject(new Error('brew_failed'));
    };
    const timer = setTimeout(fail, limits[action]);
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (output.length + chunk.length > 512 * 1024) fail();
      else output += chunk;
    });
    child.once('error', () => reject(new Error('brew_start_failed')));
    child.once('close', code => {
      clearTimeout(timer);
      if (action === 'upgrade') swapping = false;
      if (code === 0 || (action === 'outdated' && code === 1)) resolve(output);
      else reject(new Error('brew_failed'));
    });
  });
}

export class CodexHomebrew {
  constructor(private readonly prefixes = process.platform === 'darwin' ? ['/opt/homebrew', '/usr/local'] : []) {}

  identify(path: string, version: string) {
    const prefix = this.prefixes.find(dir => path === join(dir, 'bin/codex'));
    if (prefix) return inspect(prefix, version);
  }

  matches(source: Cask, installed: string) {
    const current = inspect(source.prefix, installed);
    return !!current && current.fingerprint === source.fingerprint
      && current.target === source.target && current.program === source.program;
  }

  private checked(source: Cask, installed: string, action: Action) {
    if (!this.matches(source, installed)) throw new Error('brew_changed');
    return run(source, action);
  }

  async latest(source: Cask, installed: string, refresh: boolean) {
    if (refresh) {
      try { await this.checked(source, installed, 'outdated'); }
      catch { /* A cached catalog may still be valid. Check the tap, token and installed version below. */ }
    }
    const data: unknown = JSON.parse(await this.checked(source, installed, 'info'));
    if (!isRecord(data) || !Array.isArray(data.casks) || data.casks.length !== 1) return;
    const item: unknown = data.casks[0];
    if (isRecord(item) && item.tap === 'homebrew/cask' && item.token === 'codex'
      && item.installed === installed && typeof item.version === 'string') return item.version;
  }

  async fetch(source: Cask, installed: string) {
    await this.checked(source, installed, 'fetch');
  }

  async upgrade(source: Cask, installed: string) {
    await this.checked(source, installed, 'upgrade');
  }
}
