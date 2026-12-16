export function mountHost(window: Window): {
  events: string[];
  writes: { id: string; method: string; params: Record<string, unknown> }[];
  reply(id: string, result: Record<string, unknown>): void;
  receipt(details: Record<string, unknown>): void;
  line(id: string, line: string): void;
  done(id: string): void;
  dispose(): void;
};
