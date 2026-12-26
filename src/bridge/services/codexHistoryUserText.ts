// turn/steer accepts text and images but no additionalContext. Bind the
// appended block to the recorded client ID so pasted delimiters stay visible.
function steerBoundary(id: string) {
  return '\n\n<ide-context>\n<!-- ccgui-steer:' + id + ' -->\n';
}

export function codexSteerText(text: string, id: string, files: unknown) {
  return typeof files === 'string' && files ? text + steerBoundary(id) + files + '\n</ide-context>' : text;
}

export function normalizeCodexUserTextForHistory(text: string, steerId?: string) {
  if (steerId) {
    const boundary = text.indexOf(steerBoundary(steerId));
    return boundary >= 0 ? text.slice(0, boundary) : text;
  }
  const trimmed = String(text || '').trim();
  if (!trimmed) return '';

  // Codex auto-injects the project's AGENTS.md as a whole user turn at session
  // start (e.g. "# AGENTS.md instructions for <path>\n\n<INSTRUCTIONS>…"). It is
  // context, not something the user typed, so drop it entirely.
  if (/^#\s*AGENTS\.md instructions for\b/i.test(trimmed)) return '';

  let normalized = trimmed;
  // Handle both singular (<agent-instructions>) and plural (<agents-instructions>) forms.
  // See message-service.js — plural wraps AGENTS.md content, singular wraps agentPrompt.
  normalized = normalized.replace(/<agents?-instructions>[\s\S]*?<\/agents?-instructions>\s*/gi, '');
  normalized = normalized.replace(/<environment_context>[\s\S]*?<\/environment_context>\s*/gi, '');
  normalized = normalized.replace(/<ide-context>[\s\S]*?<\/ide-context>\s*/gi, '');
  // Codex CLI injects a <recommended_plugins> context block as the first user
  // turn (upstream bdcf21b2): stripped here so it cannot become the session title.
  normalized = normalized.replace(/<recommended_plugins>[\s\S]*?<\/recommended_plugins>\s*/gi, '');

  // Fallback for malformed/truncated wrapper blocks without explicit closing tags.
  normalized = normalized.replace(/<agents?-instructions>[\s\S]*$/i, '');
  normalized = normalized.replace(/<environment_context>[\s\S]*$/i, '');
  normalized = normalized.replace(/<ide-context>[\s\S]*$/i, '');
  normalized = normalized.replace(/<recommended_plugins>[\s\S]*$/i, '');

  // Codex rollout files store the fully augmented prompt (unlike Claude .jsonl),
  // so the appended markdown context blocks land here too. Mirror IDEA's
  // UserMessageSanitizer (CodexMessageConverter) and cut them off.
  normalized = stripAppendedContextMarkers(normalized);

  normalized = normalized.trim();
  if (normalized) return normalized;

  if (looksLikeCodexInjectedContext(trimmed)) {
    return '';
  }

  const lines = trimmed.split('\n').map(line => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (
      line.startsWith('<') ||
      line.startsWith('### ') ||
      line.startsWith('Workspace folders:') ||
      line.startsWith('Root: ') ||
      line.startsWith('The following context was supplied by the IDE.')
    ) {
      continue;
    }
    return line;
  }
  return '';
}

// Ported from IDEA UserMessageSanitizer.APPENDED_CONTEXT_MARKERS: when the IDE
// bridge appends a markdown context block after the user's text, cut from the
// earliest marker so only the typed prompt remains.
const APPENDED_CONTEXT_MARKERS: readonly string[] = [
  '\n\n## Agent Role and Instructions\n\n',
  '\n\n## Workspace Context\n\n',
  '\n\n## Project Modules\n\nThis project contains multiple modules:\n',
  '\n\n## Active Terminal Session\n\nThe user is working in the following terminal context:\n\n',
  '\n\n## Referenced Files\n\nThe following files were referenced by the user:\n\n',
  '\n\n## IDE Context\n\n',
  "\n\n## User's Current IDE Context\n\nThe user is viewing this file in their IDE.",
  "\n\n## User's Current IDE Context\n\nThe user is working in an IDE.",
  '\n\n## Runtime Context\n\n',
  '\n\n### Multi-Project Workspace Structure\n\n',
  '\n\n### Project Module Structure\n\nThis project contains multiple modules:\n',
];

function stripAppendedContextMarkers(text: string): string {
  let cutIndex = -1;
  for (const marker of APPENDED_CONTEXT_MARKERS) {
    const idx = text.indexOf(marker);
    if (idx <= 0) continue;
    if (text.slice(0, idx).trim() === '') continue;
    if (cutIndex === -1 || idx < cutIndex) cutIndex = idx;
  }
  return cutIndex < 0 ? text : text.slice(0, cutIndex);
}

function looksLikeCodexInjectedContext(text: string): boolean {
  const trimmed = String(text || '').trim();
  if (!trimmed) return false;
  return (
    /^<environment_context>[\s\S]*<\/environment_context>$/i.test(trimmed) ||
    /^<ide-context>[\s\S]*<\/ide-context>$/i.test(trimmed) ||
    /^<agents?-instructions>[\s\S]*<\/agents?-instructions>$/i.test(trimmed) ||
    /^<recommended_plugins>[\s\S]*<\/recommended_plugins>$/i.test(trimmed) ||
    /^<environment_context>[\s\S]*$/i.test(trimmed) ||
    /^<ide-context>[\s\S]*$/i.test(trimmed) ||
    /^<agents?-instructions>[\s\S]*$/i.test(trimmed) ||
    /^<recommended_plugins>[\s\S]*$/i.test(trimmed)
  );
}
