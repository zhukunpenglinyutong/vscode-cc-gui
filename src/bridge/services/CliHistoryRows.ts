import { isRecord } from './codemossJsonStore';
import { type Json, millis } from './CliHistoryFiles';

export function text(value: unknown) { return typeof value === 'string' ? value : ''; }

export function historyRow(type: 'user' | 'assistant', blocks: Json[], uuid?: string, time?: unknown, extra?: Json) {
  const content = blocks.map(block => text(block.text)).filter(Boolean).join('\n');
  return { type, content, raw:{ uuid, ...extra, message:{ role:type,content:blocks } },
    timestamp:new Date(millis(time)).toISOString() };
}

export function toolCall(id: unknown, name: unknown, input: unknown) {
  if (!text(id) || !text(name)) return [];
  return [{ type:'tool_use', id, name, input:isRecord(input) ? input : {} }];
}

export function toolResult(id: unknown, output: unknown, failed: boolean) {
  if (!text(id)) return [];
  return [historyRow('user',[{ type:'tool_result', tool_use_id:id, content:text(output), is_error:failed }])];
}

function image(block: Json) {
  const source = isRecord(block.source) ? block.source : block;
  const media = text(source.media_type ?? source.mimeType);
  if (!/^image\/(png|jpeg|gif|webp)$/.test(media) || !text(source.data)) return [];
  return [{type:'image',source:{type:'base64',media_type:media,data:source.data}}];
}

function part(block: Json): Json[] {
  switch (block.type) {
    case 'text': return text(block.text) ? [{type:'text',text:block.text}] : [];
    case 'think':
    case 'thinking': return [{type:'thinking',thinking:text(block.thinking ?? block.think)}];
    case 'tool_use':
    case 'toolCall': return toolCall(block.id,block.name,block.arguments ?? block.input);
    case 'tool_result': return text(block.tool_use_id) ? [{type:'tool_result',tool_use_id:block.tool_use_id,
      content:text(block.content),is_error:block.is_error === true}] : [];
    case 'attachment': return text(block.fileName) ? [{type:'attachment',fileName:block.fileName}] : [];
    case 'image': return image(block);
    default: return [];
  }
}

export function messageBlocks(content: unknown): Json[] {
  return Array.isArray(content) ? content.filter(isRecord).flatMap(part)
    : text(content) ? [{type:'text',text:content}] : [];
}

// Pi and mcode 0.7 store message objects. DSH and ZCode return the same
// envelope with already translated tool blocks. Never forward raw RPC fields.
export function messageRows(message: Json, id?: string, timestamp?: unknown): Json[] {
  const blocks = messageBlocks(message.content);
  const role = message.role;
  if (role === 'toolResult') {
    return toolResult(message.toolCallId ?? message.tool_call_id,blocks.map(b=>text(b.text)).join('\n'),message.isError === true);
  }
  if (role === 'compactionSummary') {
    return [historyRow('user',[{type:'text',text:text(message.summary)}],id,timestamp,{isCompactSummary:true})];
  }
  if ((role !== 'assistant' && role !== 'user') || !blocks.length) return [];
  return [historyRow(role,blocks,id,timestamp ?? message.timestamp)];
}

export function remoteRows(data: Json[]) {
  return data.flatMap(row => {
    if (row.type !== 'user' && row.type !== 'assistant') return [];
    const msg = isRecord(row.message) ? row.message : row;
    return messageRows({role:row.type,content:msg.content},text(row.uuid),row.timestamp);
  });
}
