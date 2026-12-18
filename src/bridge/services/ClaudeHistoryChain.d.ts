// Pure v0.7 chain selector. The session service also loads CLI path helpers
// using import.meta.url and is not part of the CommonJS extension bundle.
declare module '*/ai-bridge/services/claude/conversation-chain.js' {
  export function selectConversationChain(entries: readonly unknown[]): unknown[];
}
