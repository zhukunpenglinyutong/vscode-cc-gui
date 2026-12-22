import type { ClaudeMessage } from '../webview/src/types';

export function mountHost(window: Window, history?: { sessionId: string; title: string; rows: ClaudeMessage[] }): {
  events: string[];
  readonly presentation: 'rendered' | 'committed' | undefined;
  readonly heldParts: number;
  holdParts(): void;
  deliverParts(options?: { dropFirst?: boolean }): void;
  writes: { id: string; method: string; params: Record<string, unknown> }[];
  reply(id: string, result: Record<string, unknown>): void;
  receipt(details: Record<string, unknown>): void;
  line(id: string, line: string): void;
  done(id: string): void;
  dispose(): void;
};

export function mountStartupHost(window: Window): Promise<{
  replies: { type: string; code?: string }[];
  route(): Promise<void>;
  receive(): void;
  dispose(): void;
}>;
