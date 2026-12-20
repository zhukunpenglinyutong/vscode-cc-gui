declare module '*/ai-bridge/services/codex/codex-cli-version.js' {
  export const CODEX_MIN: string;
  export const CODEX_PROBE_TIMEOUT_MS: number;
  export function parseCodexVersion(line: unknown): {
    version: string; status: 'old' | 'ready'; preview?: true;
  } | undefined;
}
