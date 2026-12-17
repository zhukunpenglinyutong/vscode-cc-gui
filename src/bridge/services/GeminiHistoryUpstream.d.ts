declare module '*/ai-bridge/services/gemini/stored-step-decoder.js' {
  export function walkLengthDelimited(bytes: Uint8Array, visit: (field: number, bytes: Uint8Array) => boolean): void;
  export function agentDisplayText(bytes: Uint8Array): string | null;
  export function agentThinkingSummaries(bytes: Uint8Array): string[];
  export function checkpointSummaryText(bytes: Uint8Array): string;
  export function checkpointTimestampMs(bytes: Uint8Array): number | null;
  export function extractStepToolCalls(type: number, bytes: Uint8Array): {
    callId: string; name: string; input: Record<string, unknown>;
  }[];
  export function extractStepToolResultText(bytes: Uint8Array): string;
}
