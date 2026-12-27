import { isRecord } from './codemossJsonStore';
import { type Json, parseObject } from './CliHistoryFiles';
import { historyRow, messageRows, text, toolCall, toolResult } from './CliHistoryRows';

const MAX_TOOL_RESULT_CHARS = 20_000;

function contentParts(content: unknown) {
  if (!Array.isArray(content)) return content;
  return content.map((block: unknown) => {
    if (typeof block === 'string') return { type: 'text', text: block };
    if (isRecord(block) && !block.type && typeof block.text === 'string') return { type: 'text', text: block.text };
    return block;
  });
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

/** One parser per file. Listing counts user appends and assistant text without building the transcript. */
export class KimiWireParser {
  private counter = 0;
  readonly rows: Json[] = [];
  messageCount = 0;
  title = '';

  constructor(private readonly load: boolean) {}

  append(line: string) {
    const row = parseObject(line);
    if (!row) return;
    // Assistant and tool snapshots repeat content already emitted in loop order.
    if (row.type === 'context.append_message' && isRecord(row.message) && row.message.role === 'user') {
      this.messageCount++;
      this.user(row.message.content, 'user', row.time ?? row.message.timestamp);
    } else if (row.type === 'turn.prompt' && Array.isArray(row.input) && this.rows.at(-1)?.type !== 'user') {
      this.user(row.input, 'prompt', row.time);
    } else if (row.type === 'context.append_loop_event' && isRecord(row.event)) {
      this.loop(row.event, row.time);
    }
  }

  private user(content: unknown, source: 'user' | 'prompt', time: unknown) {
    if (!this.load && this.title) return;
    const message = { role: 'user', content: contentParts(content) };
    const [row] = messageRows(message, 'kimi-' + source + '-' + (this.counter + 1), time);
    if (!row) return;
    const body = text(row.content);
    if (!body.trim() && (!Array.isArray(message.content)
        || !message.content.some(part => isRecord(part) && (part.type === 'image' || part.type === 'attachment')))) return;
    this.title ||= body.slice(0, 120);
    this.counter++;
    if (this.load) this.rows.push(row);
  }

  private loop(event: Json, time: unknown) {
    const part = event.part;
    if (event.type === 'content.part' && isRecord(part)) {
      if (part.type === 'text' && text(part.text).trim()) this.messageCount++;
      else if (part.type !== 'think' || !text(part.think).trim()) return;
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
