// npm also downloads the native CLI. Leave time for it on slower connections.
export const sdkDownloadTimeoutMs = 300_000;
export const sdkConfirmationTimeoutMs = 60_000;

export type SdkCatalog =
  | { source: 'builtin'; versions: string[]; latestVersion?: never; error?: never }
  | { source: 'remote'; versions: string[]; latestVersion: string; error?: never }
  | { source: 'fallback'; versions: string[]; latestVersion?: never; error: string };

export function isSdkVersion(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(value);
}
