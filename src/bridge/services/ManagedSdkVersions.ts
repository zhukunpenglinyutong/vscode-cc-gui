import { isRecord } from './codemossJsonStore';
import { isSdkVersion, type SdkCatalog } from '../managedSdkProtocol';

export const sdkPackage = '@anthropic-ai/claude-agent-sdk';
// Fable support starts at this release.
export const minimumSdkVersion = '0.3.182';
const recommended = ['0.3.311', minimumSdkVersion];
const compare = new Intl.Collator('en', { numeric: true }).compare;
const maxBytes = 4 * 1024 * 1024;

export const builtinSdkCatalog: SdkCatalog = { source: 'builtin', versions: recommended };

function parseCatalog(data: unknown): SdkCatalog | undefined {
  if (!isRecord(data) || data.name !== sdkPackage || !isRecord(data.versions) || !isRecord(data['dist-tags'])) return;
  const latestVersion = data['dist-tags'].latest;
  if (!isSdkVersion(latestVersion)) return;
  const versions = new Set<string>();
  for (const [version, entry] of Object.entries(data.versions)) {
    if (isSdkVersion(version) && compare(version, minimumSdkVersion) >= 0 && compare(version, latestVersion) <= 0
      && isRecord(entry) && entry.name === sdkPackage && entry.version === version && !entry.deprecated) {
      versions.add(version);
    }
  }
  // A tag alone is not evidence that the package has a matching stable release.
  if (!versions.has(latestVersion)) return;
  for (const version of recommended) {
    if (!(version in data.versions)) versions.add(version);
  }
  return { source: 'remote', latestVersion, versions: [...versions].sort((a, b) => compare(b, a)) };
}

async function readMetadata(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { return; }
}

// Query public metadata without loading project npmrc files or running npm.
export async function querySdkVersions(signal: AbortSignal, registry?: typeof fetch): Promise<SdkCatalog> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, 8_000);
  signal.addEventListener('abort', abort, { once: true });
  try {
    const response = await (registry ?? fetch)('https://registry.npmjs.org/' + encodeURIComponent(sdkPackage), {
      headers: { Accept: 'application/vnd.npm.install-v1+json' },
      credentials: 'omit', redirect: 'error', signal: controller.signal,
    });
    return parseCatalog(await readMetadata(response))
      ?? { source: 'fallback', versions: recommended, error: 'NPM_QUERY_INVALID_RESPONSE' };
  } catch (cause) {
    const code = isRecord(cause) && isRecord(cause.cause) ? cause.cause.code : undefined;
    const error = controller.signal.aborted ? 'NPM_QUERY_TIMEOUT'
      : typeof code === 'string' && /^(ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)$/.test(code)
        ? 'NPM_QUERY_FAILED: ' + code : 'NPM_QUERY_FAILED';
    return { source: 'fallback', versions: recommended, error };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
  }
}
