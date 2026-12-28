import { isRecord } from './fileUndoPlan';
import type { TurnMeasurement } from './UsageStatisticsService';

type Data = Record<string, unknown>;
type Row = Data & { type: string; content: string; timestamp: string; raw: Data };
type Kind = 'text' | 'thinking';

export function userContentBlocks(content: string, attachments: unknown): Data[] {
  const blocks: Data[] = [];
  if (Array.isArray(attachments)) {
    for (const item of attachments) {
      if (!isRecord(item) || typeof item.mediaType !== 'string') continue;
      const { mediaType, fileName, data } = item;
      blocks.push(mediaType.startsWith('image/')
        ? { type: 'image', source: { type: 'base64', media_type: mediaType, data } }
        : { type: 'attachment', fileName, mediaType });
    }
  }
  if (content) blocks.push({ type: 'text', text: content });
  return blocks;
}

export function userRow(params: Data): Row {
  const content = typeof params.text === 'string' ? params.text : '';
  const blocks = userContentBlocks(content, params.attachments);
  return {
    type: 'user', content, timestamp: new Date().toISOString(),
    raw: { type: 'user', clientMessageId: params.clientMessageId, message: { content: blocks } },
  };
}

function blocksOf(raw: Data): Data[] {
  const content = isRecord(raw.message) ? raw.message.content : raw.content;
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

function textOf(blocks: Data[], separator = '') {
  return blocks.flatMap(b => b.type === 'text' && typeof b.text === 'string' ? [b.text] : []).join(separator);
}

function rowOf(raw: Data, content: string): Row {
  const timestamp = typeof raw.timestamp === 'string' ? raw.timestamp : new Date().toISOString();
  const type = raw.type === 'assistant' || raw.type === 'system' ? raw.type : 'user';
  return { type, timestamp, content, raw };
}

function compactBoundary(raw: Data): Data {
  const { compact_metadata: source, ...boundary } = raw;
  if (!isRecord(source)) return boundary;
  const metadata = isRecord(boundary.compactMetadata) ? { ...boundary.compactMetadata } : {};
  for (const [from, to] of [
    ['pre_tokens', 'preTokens'], ['post_tokens', 'postTokens'],
    ['duration_ms', 'durationMs'], ['cumulative_dropped_tokens', 'cumulativeDroppedTokens'],
  ]) {
    if (typeof source[from] === 'number' && Number.isFinite(source[from])) metadata[to] = source[from];
  }
  if (typeof source.trigger === 'string') metadata.trigger = source.trigger;
  if (typeof source.user_context === 'string') metadata.userContext = source.user_context;
  return { ...boundary, compactMetadata: metadata };
}

export function compactRow(raw: Data) {
  if (raw.type === 'system' && raw.subtype === 'compact_boundary') return rowOf(compactBoundary(raw), '');
  if ((raw.type === 'user' || raw.type === 'assistant') && raw.isCompactSummary === true) {
    return rowOf(raw, textOf(blocksOf(raw)));
  }
}

function fingerprint(block: Data) {
  if (block.type === 'tool_use') return 'use:' + block.id;
  if (block.type === 'tool_result') return 'result:' + block.tool_use_id;
  if (block.type === 'text') return 'text:' + block.text;
  if (block.type === 'thinking') return 'thinking:' + block.thinking;
}

/** One live assistant accumulates blocks. Tool results and steers keep the live cursor.
 * A compaction closes the segment and starts fresh delta buffers. */
export class ClaudeStreamTranscript {
  private readonly rows: Data[] = [];
  private readonly interTurnUuids = new Set<string>();
  private backgroundTurn = 0;
  private readonly tools = new Map<string, Data>();
  private readonly results = new Map<string, Data>();
  private assistant?: Row;
  private closed?: Row;
  private occupancy?: Data;
  private readonly segmentIds = new Map<string,Row>();
  private blocks: Data[] = [];
  private boundary = false;
  private snapshotEcho = new Map<Kind, string>();
  private readonly joinedEcho: { text: string; suffix?: string }[] = [];

  load(messages: unknown) {
    if (!Array.isArray(messages) || !messages.every(isRecord)) return false;
    this.rows.length = 0;
    for (const row of messages) this.rows.push(row);
    return true;
  }

  snapshot() { return JSON.stringify(this.rows); }

  get length() { return this.rows.length; }

  // A handoff appears here only after SDK acceptance. Failure before startup
  // keeps the id available, and explicit retries create a new handoff.
  hasPrompt(clientMessageId: string) {
    return this.rows.some(row => row.type === 'user' && isRecord(row.raw)
      && row.raw.clientMessageId === clientMessageId);
  }

  begin(prompt: Row) {
    this.rows.push(prompt);
    this.nextFollowUp();
    this.segmentIds.clear();
    this.closed = undefined;
    this.occupancy = undefined;
    this.resetSegment();
  }

  private resetSegment() {
    this.blocks = [];
    this.assistant = undefined;
    this.boundary = false;
    this.tools.clear();
    this.results.clear();
    this.snapshotEcho.clear();
    this.joinedEcho.length = 0;
  }

  markBoundary() {
    this.boundary = true;
    this.snapshotEcho.clear();
    this.joinedEcho.length = 0;
  }

  context(used: number, size?: number) {
    this.occupancy = { input_tokens:used, ...(size && { model_context_window:size }) };
    if (this.assistant) this.assistant.raw.usage = this.occupancy;
  }

  private ensureAssistant() {
    if (!this.assistant) {
      this.assistant = rowOf({ type: 'assistant', message: { content: this.blocks } }, '');
      if (this.occupancy) this.assistant.raw.usage = this.occupancy;
      this.rows.push(this.assistant);
    }
    return this.assistant;
  }

  // A structural [MESSAGE] may be followed by the same snapshot's delta.
  // Never compare adjacent free-running tokens: repeated text is legitimate.
  delta(kind: Kind, value: string) {
    // The bridge compares each snapshot block with its last streamed index.
    // It can echo the full block or just the part after a shared prefix.
    if (kind === 'text' && this.joinedEcho.length) {
      const index = this.joinedEcho.findIndex(block => block.text === value || block.suffix === value);
      if (index >= 0) {
        this.joinedEcho.splice(0, index + 1);
        this.snapshotEcho.delete(kind);
        return '';
      }
      this.joinedEcho.length = 0;
    }
    const echo = this.snapshotEcho.get(kind);
    if (echo) {
      if (echo.startsWith(value)) {
        this.snapshotEcho.set(kind, echo.slice(value.length));
        return '';
      }
      this.snapshotEcho.delete(kind);
      if (value.startsWith(echo)) value = value.slice(echo.length);
    }
    if (!value) return '';
    const assistant = this.ensureAssistant();
    const previous = this.blocks[this.blocks.length - 1];
    if (!this.boundary && previous?.type === kind && typeof previous[kind] === 'string') previous[kind] += value;
    else this.blocks.push({ type: kind, [kind]: value });
    this.boundary = false;
    if (kind === 'text') assistant.content += value;
    return value;
  }

  // A known tool id anchors both sides of a cumulative snapshot. The first
  // such frame can cover only a suffix of the already streamed text.
  private snapshotStart(incoming: Data[]) {
    const anchor = incoming.findIndex(b => b.type === 'tool_use' && typeof b.id === 'string' && this.tools.has(b.id));
    if (anchor >= 0) {
      const id = incoming[anchor].id;
      const index = this.blocks.findIndex(b => b.type === 'tool_use' && b.id === id);
      return { index: index - anchor, anchored: true };
    }
    const tool = incoming.findIndex(b => b.type === 'tool_use');
    const length = tool < 0 ? incoming.length : tool;
    return { index: Math.max(0, this.blocks.length - length), anchored: false };
  }

  private snapshotText(kind: Kind, text: string, index: number, anchored: boolean) {
    const candidate = this.blocks[index];
    const existing = candidate?.type === kind ? candidate[kind] : undefined;
    if (typeof existing === 'string') {
      if (text.startsWith(existing)) {
        candidate[kind] = text;
        return text.slice(existing.length);
      }
      if (existing.startsWith(text)) return '';
      if (anchored) {
        candidate[kind] = text;
        return text;
      }
    }
    this.blocks.push({ type: kind, [kind]: text });
    return text;
  }

  // A tool snapshot may regroup several [BLOCK_RESET] sections. Compare
  // continuous text between tools before matching individual block positions.
  private alignToolText(incoming: Data[]) {
    const firstTool = incoming.findIndex(block => block.type === 'tool_use');
    if (firstTool < 0 || this.blocks.length < 2 || !incoming.some(block => block.type === 'text')) return incoming;
    const positions = new Map<string, number>();
    for (const [i, block] of this.blocks.entries()) {
      if (block.type === 'tool_use' && typeof block.id === 'string') positions.set(block.id, i);
    }
    const position = (block: Data | undefined) => block?.type === 'tool_use' && typeof block.id === 'string'
      ? positions.get(block.id) : undefined;
    const aligned: Data[] = [];
    for (let i = 0; i < incoming.length;) {
      if (incoming[i].type !== 'text') {
        aligned.push(incoming[i++]);
        continue;
      }
      const from = i;
      while (incoming[i]?.type === 'text') i++;
      const run = incoming.slice(from, i);
      const left = position(incoming[from - 1]), right = position(incoming[i]);
      const part = left !== undefined || right !== undefined || i === firstTool
        ? this.alignTextRun(run, left, right) : run;
      for (const block of part) aligned.push(block);
    }
    return aligned;
  }

  private alignTextRun(run: Data[], left?: number, right?: number) {
    let start: number, end: number;
    if (left !== undefined) {
      start = end = left + 1;
      while (this.blocks[end]?.type === 'text') end++;
    } else {
      start = end = right ?? this.blocks.length;
      while (this.blocks[start - 1]?.type === 'text') start--;
    }
    if (end - start < 2) return run;
    const live = this.blocks.slice(start, end);
    const existing = textOf(live), incoming = textOf(run);
    const last = live.length - 1;
    const tail = live[last].text;
    if (!incoming || typeof tail !== 'string') return run;
    // Only a known tool identifies a shorter replay. A new tool may be
    // preceded by a genuine repeat of a phrase from an earlier block.
    if (incoming.startsWith(existing)) {
      live[last] = { type: 'text', text: tail + incoming.slice(existing.length) };
    } else if ((left === undefined && right === undefined) || !existing.startsWith(incoming)) {
      return run;
    }
    for (const { text } of run) {
      if (typeof text !== 'string' || !text) continue;
      this.joinedEcho.push({ text, suffix: text.startsWith(tail) ? text.slice(tail.length) : undefined });
    }
    return live;
  }

  /** Streaming Claude sends full snapshots only for tools. The same record
   * can revise an existing tool's arguments or replay already streamed text. */
  assistantMessage(raw: Data) {
    const incoming = blocksOf(raw);
    if (!incoming.length) return false;
    // A delayed replay belongs to the segment in which its SDK record arrived.
    if (typeof raw.uuid === 'string') {
      const previous = this.segmentIds.get(raw.uuid);
      if (previous && previous !== this.assistant) return false;
    }
    this.joinedEcho.length = 0;
    const blocks = this.alignToolText(incoming);
    const assistant = this.ensureAssistant();
    if (typeof raw.uuid === 'string') this.segmentIds.set(raw.uuid, assistant);
    const echoed = new Map<Kind, string>();
    const { index, anchored } = this.snapshotStart(blocks);
    for (const [offset, block] of blocks.entries()) {
      if (block.type === 'tool_use' && typeof block.id === 'string' && typeof block.name === 'string') {
        const old = this.tools.get(block.id);
        if (old) Object.assign(old, block);
        else {
          this.tools.set(block.id, block);
          this.blocks.push(block);
        }
        this.boundary = true;
      } else if (block.type === 'thinking' || block.type === 'text') {
        const kind = block.type;
        const text = block[kind] ?? block.text;
        if (typeof text !== 'string' || !text) continue;
        const appended = this.snapshotText(kind, text, index + offset, anchored);
        if (appended) echoed.set(kind, (echoed.get(kind) ?? '') + appended);
        this.boundary = false;
      }
    }
    this.snapshotEcho = echoed;
    assistant.content = textOf(this.blocks);
    if (typeof raw.uuid === 'string') assistant.raw.uuid = raw.uuid;
    if (isRecord(raw.message)) assistant.raw.message = { ...raw.message, content: this.blocks };
    return true;
  }

  compact(row: Row) {
    const { raw } = row;
    if (raw.uuid && this.rows.some(row => isRecord(row.raw) && row.raw.uuid === raw.uuid)) return false;
    const previous = this.rows.at(-1);
    const paired = raw.isCompactSummary === true && isRecord(previous?.raw) && previous.raw.subtype === 'compact_boundary';
    if (!paired) {
      if (this.assistant) this.closed = this.assistant;
      this.resetSegment();
    }
    this.rows.push(row);
    return paired ? 'summary' : 'cut';
  }

  userMessage(raw: Data) {
    const blocks = blocksOf(raw);
    const added: Data[] = [];
    let changed = false;
    for (const block of blocks) {
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const old = this.results.get(block.tool_use_id);
      if (old) Object.assign(old, block);
      else {
        added.push(block);
        this.results.set(block.tool_use_id, block);
      }
      changed = true;
    }
    if (added.length) {
      this.rows.push(rowOf({ ...raw, message: { content: added } }, '[tool_result]'));
      this.markBoundary();
    }
    return changed;
  }

  boundaryAtCursor() {
    return { text: this.assistant?.content ?? '', blockCount: this.blocks.length };
  }

  insert(row: Row) {
    // A steer before the first delta still belongs after the live assistant.
    this.ensureAssistant();
    this.rows.push(row);
    row.steerBoundary = this.boundaryAtCursor();
  }

  remove(row: Row) {
    const index = this.rows.indexOf(row);
    if (index >= 0) this.rows.splice(index, 1);
  }

  get text() { return (this.assistant ?? this.closed)?.content ?? ''; }

  baseline() {
    let content = '', thinking = '';
    const boundaries = [];
    for (let i = 0; i < this.blocks.length; i++) {
      const b = this.blocks[i];
      if (b.type === 'text' && typeof b.text === 'string') content += b.text;
      else if (b.type === 'thinking' && typeof b.thinking === 'string') thinking += b.thinking;
      else continue;
      if (i + 1 < this.blocks.length) boundaries.push({ contentLength: content.length, thinkingLength: thinking.length });
    }
    if (this.boundary) boundaries.push({ contentLength: content.length, thinkingLength: thinking.length });
    return JSON.stringify({ content, thinking, boundaries });
  }

  // MessageDurationFooter reads whole-turn usage exclusively from raw. The
  // preceding [USAGE] packets describe individual API calls and cannot fill it.
  result(duration: unknown, usage?: TurnMeasurement) {
    const owner = this.assistant ?? this.closed;
    if (!owner) return;
    if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) owner.durationMs = duration;
    if (usage?.costOverride !== undefined) owner.raw.turnCostUsd = usage.costOverride;
    if (usage) owner.raw.turnUsage = {
      input_tokens: usage.inputTokens, output_tokens: usage.outputTokens,
      cache_creation_input_tokens: usage.cacheWrite, cache_read_input_tokens: usage.cacheRead,
    };
  }

  finish(failure?: string) {
    if (this.assistant && !this.blocks.length) this.remove(this.assistant);
    if (failure) this.rows.push({ type: 'error', content: failure, raw: {}, timestamp: new Date().toISOString() });
  }

  // React assigns positive stream ids in the live realm. Replayed background
  // groups need separate ids so mergeConsecutiveAssistantMessages keeps their
  // boundaries even if no new user row separates two native replies.
  nextFollowUp() { this.backgroundTurn--; }

  // A background assistant emits one record per block with a common message
  // id. Preserve the merged shape the React follow-up callback renders.
  interTurn(raw: Data) {
    if (raw.parent_tool_use_id || !isRecord(raw.message)) return false;
    const blocks = blocksOf(raw);
    const user = raw.type === 'user';
    if (user ? !blocks.some(b => b.type === 'tool_result') : raw.type !== 'assistant') return false;
    if (typeof raw.uuid === 'string' && raw.uuid) {
      if (this.interTurnUuids.has(raw.uuid)) return false;
      this.interTurnUuids.add(raw.uuid);
    }
    const { id } = raw.message;
    if (!user && typeof id === 'string' && id) {
      const previous = this.rows.find(row => row.__turnId === this.backgroundTurn && isRecord(row.raw)
        && isRecord(row.raw.message) && row.raw.message.id === id);
      if (previous && isRecord(previous.raw)) {
        const prior = blocksOf(previous.raw);
        const seen = new Set(prior.map(fingerprint));
        for (const b of blocks) if (!seen.has(fingerprint(b))) prior.push(b);
        previous.content = textOf(prior, '\n');
        previous.raw.message = { ...raw.message, content: prior };
        return true;
      }
    }
    if (!user && (!blocks.length || textOf(blocks).trim() === 'No response requested.')) return false;
    const row = rowOf(raw, user ? '[tool_result]' : textOf(blocks, '\n'));
    if (!user) Object.assign(row, { __turnId: this.backgroundTurn, __interTurn: true });
    this.rows.push(row);
    return true;
  }
}
