import { isRecord } from '../../../vscode-webview/pageState';
import { isQueueRow } from '../../../vscode-webview/queueRecovery';
import { sendBridgeEvent } from '../utils/bridge';
import type { QueuedMessage } from './useMessageQueue';
import type { Attachment } from '../components/ChatInputBox/types';

export interface QueueBackup {
  owner: string;
  revision: number;
  items: (QueuedMessage & { verifyPending?: boolean; error?: string })[];
}

export interface QueueRecoveryReply {
  owner?: string;
  candidates?: QueueBackup[];
  items?: QueuedMessage[];
  revision?: number;
  blobHash?: string;
}

interface Request {
  action: string;
  provider: string;
  sessionId: string | null;
  owner?: string;
  revision?: number;
  items?: unknown[];
  sourceOwners?: string[];
  requestedIds?: string[];
  itemId?: string;
  attachment?: Attachment;
}

// Ordinary sends wait on these two operations. Large uploads and restores can take longer.
const DISPATCH_TIMEOUT_MS = 1000;
const BACKUP_TIMEOUT_MS = 30000;

function validItems(value: unknown): value is QueuedMessage[] {
  return Array.isArray(value) && value.every(isQueueRow);
}

function validReply(value: Record<string, unknown>): value is Record<string, unknown> & QueueRecoveryReply {
  return (value.owner === undefined || typeof value.owner === 'string')
    && (value.revision === undefined || Number.isSafeInteger(value.revision))
    && (value.blobHash === undefined || typeof value.blobHash === 'string')
    && (value.items === undefined || validItems(value.items))
    && (value.candidates === undefined || (Array.isArray(value.candidates) && value.candidates.every((group: unknown) =>
      isRecord(group) && typeof group.owner === 'string' && Number.isSafeInteger(group.revision) && validItems(group.items))));
}

/** Each request listens before dispatch; late replies belong only to its originating page. */
export function queueRecoveryRequest(request: Request): Promise<QueueRecoveryReply> {
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const finish = (error?: string, reply?: QueueRecoveryReply) => {
      window.removeEventListener('queue-recovery-response', receive);
      window.removeEventListener('pagehide', close);
      clearTimeout(timer);
      if (error) reject(new Error(error));
      else resolve(reply ?? {});
    };
    const close = () => finish('STALE_BINDING');
    const receive = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const reply: unknown = event.detail;
      if (!isRecord(reply) || reply.requestId !== requestId) return;
      if (reply.ok === false) {
        finish(typeof reply.error === 'string' && reply.error ? reply.error : 'QUEUE_BACKUP_FAILED');
      } else if (reply.ok !== true || !validReply(reply)) {
        finish(canConsumeBackup ? 'QUEUE_RESTORE_UNCONFIRMED' : 'QUEUE_BACKUP_FAILED');
      } else {
        finish(undefined, reply);
      }
    };
    const timeout = request.action === 'bind' || request.action === 'markDispatch'
      ? DISPATCH_TIMEOUT_MS : BACKUP_TIMEOUT_MS;
    const canConsumeBackup = request.action === 'restore' || request.action === 'retryItem';
    const timer = setTimeout(() => finish(canConsumeBackup ? 'QUEUE_RESTORE_UNCONFIRMED' : 'QUEUE_BACKUP_TIMEOUT'), timeout);
    window.addEventListener('queue-recovery-response', receive);
    window.addEventListener('pagehide', close);
    if (!sendBridgeEvent('queue_recovery', JSON.stringify({ ...request, requestId }))) finish('QUEUE_BRIDGE_UNAVAILABLE');
  });
}
