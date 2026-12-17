declare module '*/ai-bridge/services/dsh/preset-overlay.js' {
  export function getKnownDshPresetIds(): string[];
  export function isKnownDshPresetId(id: string): boolean;
}
