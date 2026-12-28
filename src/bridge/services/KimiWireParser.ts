import { isRecord } from './codemossJsonStore';
import { type Json, parseObject } from './CliHistoryFiles';
import { historyRow, messageBlocks, messageRows, text, toolCall, toolResult } from './CliHistoryRows';

const MAX_TOOL_RESULT_CHARS = 20_000;

function contentParts(content: unknown): Json[] {
  if (!Array.isArray(content)) return messageBlocks(content);
  return messageBlocks(content.map((block: unknown) => {
    if (typeof block === 'string') return { type: 'text', text: block };
    if (isRecord(block) && !block.type && typeof block.text === 'string') return { type: 'text', text: block.text };
    return block;
  }));
}

function failed(value: Json) {
  return [value.isError, value.is_error].some(flag => flag === true || text(flag).toLowerCase() === 'true')
    || (value.error != null && value.error !== false);
}

function resultText(value: unknown) {
  const output = isRecord(value) ? value.output ?? value.error ?? value : value;
  if (output == null) return '';
  const raw = typeof output === 'string' ? output : JSON.stringify(output);
  const body = raw.trim().replace(/\s+/g, ' ');
  return body.length <= MAX_TOOL_RESULT_CHARS ? body : body.slice(0, MAX_TOOL_RESULT_CHARS - 1) + '…';
}

/** Listing and replay share the same turn boundaries and duplicate checks. */
export class KimiWireParser {
  private counter = 0;
  private input?: { source: 'user' | 'prompt'; body: string; media: boolean };
  private loopText = '';
  readonly rows: Json[] = [];
  messageCount = 0;
  title = '';

  constructor(private readonly load: boolean) {}

  append(line: string) {
    const row = parseObject(line);
    if (!row) return;
    if (row.type === 'context.append_message' && isRecord(row.message)) {
      const { role, content, timestamp } = row.message;
      if (role === 'user') this.user(content, 'user', row.time ?? timestamp);
      if (role === 'assistant') this.assistant(content, row.time ?? timestamp);
    } else if (row.type === 'turn.prompt' && Array.isArray(row.input)) {
      this.user(row.input, 'prompt', row.time);
    } else if (row.type === 'context.append_loop_event' && isRecord(row.event)) {
      this.loop(row.event, row.time);
    }
  }

  private user(content: unknown, source: 'user' | 'prompt', time: unknown) {
    const parts = contentParts(content);
    const body = parts.filter(part => part.type === 'text').map(part => text(part.text)).filter(Boolean).join('\n');
    const media = parts.some(part => part.type === 'image' || part.type === 'attachment');
    if (!body.trim() && !media) return;
    const previous = this.input;
    const paired = previous && previous.source !== source && previous.body === body;
    // Pair at most once, in either order. Keep the richer input when only
    // one representation carries the attachment.
    this.input = paired ? undefined : { source, body, media };
    this.loopText = '';
    if (paired && (media === previous.media ? source === 'prompt' : !media)) return;
    this.title ||= body.slice(0, 120);
    if (!paired) this.messageCount++;
    if (!this.load) return;
    if (!paired) this.counter++;
    const index = paired ? this.rows.length - 1 : this.rows.length;
    this.rows[index] = historyRow('user', parts, 'kimi-' + source + '-' + this.counter, time);
  }

  private assistant(content: unknown, time: unknown) {
    // Loop events own tool and thinking order. An assistant append may be
    // the only surviving copy of the answer in older or incomplete logs.
    this.input = undefined;
    const parts = contentParts(content).filter(part => part.type === 'text' && text(part.text));
    const body = parts.map(part => text(part.text)).join('');
    const emitted = this.loopText;
    this.loopText = '';
    if (!body.trim() || body === emitted) return;
    this.messageCount++;
    if (this.load) this.rows.push(historyRow('assistant', parts, 'kimi-text-' + ++this.counter, time));
  }

  private loop(event: Json, time: unknown) {
    const part = event.part;
    if (event.type === 'content.part' || event.type === 'tool.call' || event.type === 'tool.result') this.input = undefined;
    if (event.type === 'content.part' && isRecord(part)) {
      if (part.type === 'text' && text(part.text).trim()) {
        this.messageCount++;
        this.loopText += text(part.text);
      } else if (part.type !== 'think' || !text(part.think).trim()) return;
      if (this.load) this.rows.push(...messageRows({ role: 'assistant', content: [part] },
        'kimi-' + part.type + '-' + ++this.counter, time));
    } else if (this.load && event.type === 'tool.call') {
      const id = text(event.toolCallId).trim() || text(event.uuid).trim() || 'kimi-tool-' + ++this.counter;
      const blocks = toolCall(id, text(event.name).trim() || 'tool', event.args);
      this.rows.push(historyRow('assistant', blocks, undefined, time));
    } else if (this.load && event.type === 'tool.result') {
      const id = text(event.toolCallId).trim() || 'kimi-tool-' + ++this.counter;
      const error = failed(event) || (isRecord(event.result) && failed(event.result));
      this.rows.push(...toolResult(id, resultText(event.result), error));
    }
  }
}
