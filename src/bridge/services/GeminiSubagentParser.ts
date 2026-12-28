import { extractStepToolCalls, extractStepToolResultText } from '../../../ai-bridge/services/gemini/stored-step-decoder.js';
import type { Json } from './CliHistoryFiles';

export const geminiId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const childId = /(?:conversationId|conversation_id)["']?\s*[:=]\s*["']?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})/gi;
const envelope = /\[Message\]\s+timestamp=\S+\s+sender=(\S+)\s+priority=\S+\s+content=/g;

function collectCompletions(payload: Uint8Array, completions: Map<string, string>) {
  const body = Buffer.from(payload).toString('utf8');
  // Every envelope terminates the preceding report, even a background task
  // whose sender cannot identify a child. Plain newlines belong to the body.
  const headers = [...body.matchAll(envelope)];
  for (const [index, match] of headers.entries()) {
    const sender = match[1];
    if (match.index === undefined || !geminiId.test(sender)) continue;
    const result = body.slice(match.index + match[0].length, headers[index + 1]?.index)
      .split(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/, 1)[0].trim();
    if (result) completions.set(sender.toLowerCase(), result);
  }
}

/** Only the result of the native invoke_subagent tool establishes a parent-child mapping. */
export function geminiParentSteps(steps: Json[]) {
  const completions = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const { step_type: type, step_payload: data } of steps) {
    if (!(data instanceof Uint8Array)) continue;
    if (type === 101 || type === '101') {
      collectCompletions(data, completions);
      continue;
    }
    const [call] = extractStepToolCalls(132, data);
    if (!call?.callId || call.name.toLowerCase() !== 'invoke_subagent') continue;
    const ids = new Set<string>();
    for (const match of extractStepToolResultText(data).matchAll(childId)) ids.add(match[1].toLowerCase());
    if (ids.size) children.set(call.callId, [...ids]);
  }
  return { children, completions };
}

export type ParentSteps = ReturnType<typeof geminiParentSteps>;

export function resolveGeminiAgent(parent: ParentSteps, toolUseId: string, explicit?: string) {
  const suffix = /--(\d+)$/.exec(toolUseId);
  const key = suffix ? toolUseId.slice(0, suffix.index) : toolUseId;
  const ids = parent.children.get(key);
  if (!ids) return;
  const id = explicit?.trim().toLowerCase();
  // An explicit ID wins over the index but must belong to this call.
  return id ? ids.find(candidate => candidate === id) : ids[suffix ? Number(suffix[1]) : 0];
}
