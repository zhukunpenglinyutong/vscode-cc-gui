import { readFileSync, realpathSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { selectConversationChain } from '../../../ai-bridge/services/claude/conversation-chain.js';
import { filterDeadBranchEntries } from './claudeConversationChain';
import { validSteerId } from './ClaudeSteer';
import { compactRow } from './ClaudeStreamTranscript';
import { isRecord } from './fileUndoPlan';
import { captureListedFile } from './historyDeletionFile';
import { isValidSessionId } from './historyEntrypoint';

type Data = Record<string, unknown>;
type Ledger = Map<string, string | undefined>;
type HistoryEntry = { source: unknown; metadata?: Data; compact?: ReturnType<typeof compactRow> };

// The daemon's appendSteer writes ids under the user's real home, independent
// of CLAUDE_CONFIG_DIR. An unreadable index cannot authorize an insertion.
function loadLedger(sessionId: string): Ledger {
  if (!isValidSessionId(sessionId)) return new Map();
  try {
    const root = join(realpathSync(homedir()), '.codemoss', 'steer-ledger');
    const file = join(root, sessionId + '.jsonl');
    const before = captureListedFile(root, file);
    if (!before) return new Map();
    const text = readFileSync(file, 'utf8');
    if (captureListedFile(root, file)?.version !== before.version) return new Map();
    return parseLedger(text, sessionId);
  } catch {
    // Existing history remains readable without optional steering badges.
    return new Map();
  }
}

function parseLedger(text: string, sessionId: string): Ledger {
  const ledger: Ledger = new Map();
  const conflicts = new Set<string>();
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let row: unknown;
    try { row = JSON.parse(line); } catch { continue; } // Ignore a torn append, not the preceding complete lines.
    if (!isRecord(row) || row.sessionId !== sessionId) continue;
    const { steerUuid, steerId } = row;
    if (typeof steerUuid !== 'string' || !isValidSessionId(steerUuid) || conflicts.has(steerUuid)) continue;
    if (steerId !== undefined && !validSteerId(steerId)) continue;
    if (ledger.has(steerUuid) && ledger.get(steerUuid) !== steerId) {
      conflicts.add(steerUuid);
      ledger.delete(steerUuid);
    } else ledger.set(steerUuid, steerId);
  }
  return ledger;
}

function interrupted(message: unknown) {
  if (!isRecord(message)) return false;
  const { content } = message;
  const first: unknown = Array.isArray(content)
    ? content.find((block: unknown) => isRecord(block) && block.type === 'text') : undefined;
  const text = isRecord(first) ? first.text : content;
  return typeof text === 'string' && text.startsWith('[Request interrupted');
}

function validPrompt(prompt: unknown) {
  if (typeof prompt === 'string') return !!prompt.trim();
  if (!Array.isArray(prompt) || !prompt.length) return false;
  return prompt.every((block: unknown) => {
    if (!isRecord(block)) return false;
    if (block.type === 'text') return typeof block.text === 'string';
    if (block.type !== 'image' && block.type !== 'document') return false;
    const { source } = block;
    return isRecord(source) && source.type === 'base64' && typeof source.data === 'string' && !!source.data;
  });
}

// Match v0.7 rewriteSteeredQueuedCommand after selecting the live branch.
// Only the ledger can supply badges. An arbitrary transcript's steerId, text
// or origin.kind is never evidence that this extension issued the command.
function previewEntry(row: Data, ledger: ReadonlyMap<string, string | undefined>) {
  const metadata: Data = { type: row.type };
  for (const key of ['uuid', 'parentUuid', 'timestamp']) {
    if (typeof row[key] === 'string') metadata[key] = row[key];
  }
  if (row.type === 'attachment') {
    const command = row.attachment;
    if (!isRecord(command) || command.type !== 'queued_command' || command.commandMode !== 'prompt') return;
    const { source_uuid: key, prompt } = command;
    if (typeof key !== 'string' || !ledger.has(key)) return;
    if (!validPrompt(prompt)) return;
    Object.assign(metadata, { type: 'user', steered: true, steerId: ledger.get(key) });
    return { source: { ...metadata, message: { role: 'user', content: prompt } }, metadata, key };
  }
  if (row.type !== 'user' && row.type !== 'assistant') return;
  if (row.type === 'user' && interrupted(row.message)) return;
  const key = row.type === 'user' && typeof row.uuid === 'string' && ledger.get(row.uuid)
    && isRecord(row.message) && validPrompt(row.message.content) ? row.uuid : undefined;
  if (key) Object.assign(metadata, { steered: false, steerId: ledger.get(key) });
  return { source: row, metadata, key };
}

export function* claudeHistoryRows(entries: unknown[], previewSession?: string): Iterable<HistoryEntry> {
  if (!previewSession) {
    for (const source of filterDeadBranchEntries(entries)) yield { source };
    return;
  }
  const ledger = loadLedger(previewSession);
  const seen = new Set<string>();
  // Unlike the legacy filter, the upstream selector keeps terminal
  // attachments hanging directly off the selected leaf.
  for (const source of selectConversationChain(entries)) {
    if (!isRecord(source) || source.isSidechain || source.parent_tool_use_id) continue;
    const compact = compactRow(source);
    if (compact) {
      // A summary may quote arbitrary transcript text, not supply the
      // identity or delivery flags of an actual user prompt.
      const { steerId, steered, clientMessageId, ...raw } = compact.raw;
      yield { source, compact: { ...compact, raw } };
      continue;
    }
    if (source.isMeta) continue;
    const entry = previewEntry(source, ledger);
    if (!entry || (entry.key && seen.has(entry.key))) continue;
    if (entry.key) seen.add(entry.key);
    yield entry;
  }
}
