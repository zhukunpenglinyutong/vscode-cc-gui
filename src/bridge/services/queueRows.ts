import { isRecord } from './fileUndoPlan';

type Data = Record<string, unknown>;
export type AttachmentRef = { id:string; fileName:string; mediaType:string; blobHash:string };
export type QueueRow = Data & {
  id:string; content:string; queuedAt:number; attachments?:AttachmentRef[]; dispatching?:boolean;
};

export function queueId(id: unknown): id is string {
  return typeof id === 'string' && /^[\w.:-]{1,200}$/.test(id);
}

export function requireQueue(ok: unknown, code = 'INVALID_REQUEST'): asserts ok {
  if (!ok) throw new QueueError(code);
}

export class QueueError extends Error {}

export function attachment(value: unknown) {
  requireQueue(isRecord(value) && queueId(value.id) && typeof value.fileName === 'string'
    && !!value.fileName && !/[\0\r\n]/.test(value.fileName) && typeof value.mediaType === 'string');
  return { id:value.id, fileName:value.fileName, mediaType:value.mediaType };
}

function reference(value: unknown): AttachmentRef {
  requireQueue(isRecord(value) && typeof value.blobHash === 'string' && /^[a-f0-9]{64}$/.test(value.blobHash));
  return { ...attachment(value), blobHash:value.blobHash };
}

function deliveryFields(value: Data, result: QueueRow) {
  const { status, steerReason, skills, fileTags } = value;
  if (status !== undefined && status !== 'queued') {
    requireQueue(status === 'sending' || status === 'steering' || status === 'steered-unconfirmed'
      || status === 'steered-failed' || status === 'steered');
    // A disk backup has no live turn to receive a receipt. Apply the same
    // conversion on read for older backups that already lost their steer ID.
    result.status = status === 'steering' || status === 'steered' ? 'steered-unconfirmed' : status;
    result.dispatching = true;
  }
  if (steerReason !== undefined) {
    requireQueue(queueId(steerReason));
    result.steerReason = steerReason;
  }
  if (skills !== undefined) {
    requireQueue(Array.isArray(skills));
    result.skills = skills.map((skill: unknown) => {
      requireQueue(isRecord(skill) && typeof skill.name === 'string' && skill.name && typeof skill.path === 'string' && skill.path);
      return { name: skill.name, path: skill.path };
    });
  }
  if (fileTags !== undefined) {
    requireQueue(Array.isArray(fileTags));
    result.fileTags = fileTags.map((tag: unknown) => {
      requireQueue(isRecord(tag) && typeof tag.displayPath === 'string' && typeof tag.absolutePath === 'string');
      return { displayPath: tag.displayPath, absolutePath: tag.absolutePath };
    });
  }
}

function row(value: unknown): QueueRow {
  requireQueue(isRecord(value) && queueId(value.id) && typeof value.content === 'string'
    && typeof value.queuedAt === 'number' && Number.isSafeInteger(value.queuedAt));
  const result: QueueRow = { id:value.id, content:value.content, queuedAt:value.queuedAt, verifyPending:true };
  if (value.dispatching !== undefined) {
    requireQueue(typeof value.dispatching === 'boolean');
    result.dispatching = value.dispatching;
  }
  deliveryFields(value, result);
  if (value.attachments !== undefined) {
    requireQueue(Array.isArray(value.attachments));
    result.attachments = value.attachments.map(reference);
  }
  for (const key of ['fileReferences','draftFileReferences','quotes']) {
    const map = value[key];
    if (map === undefined) continue;
    requireQueue(isRecord(map) && Object.values(map).every(item => typeof item === 'string'));
    result[key] = map;
  }
  if (value.draftContent !== undefined) {
    requireQueue(typeof value.draftContent === 'string');
    result.draftContent = value.draftContent;
  }
  if (value.draftFileSpans !== undefined) {
    requireQueue(Array.isArray(value.draftFileSpans));
    const draft = value.draftContent ?? value.content;
    let end = 0;
    result.draftFileSpans = value.draftFileSpans.map((span: unknown) => {
      requireQueue(isRecord(span) && typeof span.offset === 'number' && Number.isSafeInteger(span.offset)
        && span.offset >= end && typeof span.absolutePath === 'string' && typeof span.displayPath === 'string'
        && draft.startsWith('@' + span.displayPath, span.offset));
      end = span.offset + 1 + span.displayPath.length;
      return { offset:span.offset, absolutePath:span.absolutePath, displayPath:span.displayPath };
    });
  }
  requireQueue(result.content.trim() || result.attachments?.length);
  return result;
}

export function queueRows(values: unknown) {
  requireQueue(Array.isArray(values));
  const rows = values.map(row);
  requireQueue(new Set(rows.map(item => item.id)).size === rows.length);
  return rows;
}

export function queueIds(value: unknown): string[] {
  requireQueue(Array.isArray(value) && value.length && value.every(queueId) && value.length === new Set(value).size);
  return value;
}
