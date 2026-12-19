// Discovery and the host launch check must agree on which CLI can run app-server.
export const CODEX_MIN = '0.146.0';
export const CODEX_PROBE_TIMEOUT_MS = 12_000;
const [minMajor, minMinor, minPatch] = CODEX_MIN.split('.').map(Number);

export function parseCodexVersion(line) {
  if (typeof line !== 'string') return;
  const match = /^codex-cli[ \t]+(\d{1,9}\.\d{1,9}\.\d{1,9})(-[a-zA-Z0-9.-]+)?$/.exec(line);
  if (!match) return;
  const version = match[1];
  const [major, minor, patch] = version.split('.').map(Number);
  const status = (major - minMajor || minor - minMinor || patch - minPatch) < 0 ? 'old' : 'ready';
  return match[2] ? { version, status, preview: true } : { version, status };
}
