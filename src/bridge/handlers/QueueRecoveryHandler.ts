import * as vscode from 'vscode';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from '../services/ChatSessions';
import { trustedClaudeDirectory } from '../services/ClaudeRuntime';
import { requestObject } from '../services/chatRequest';
import { QueueRecoveryStore } from '../services/QueueRecoveryStore';
import { QueueError, queueId, requireQueue } from '../services/queueRows';

export class QueueRecoveryHandler {
  private readonly stores = new WeakMap<ChatBinding,QueueRecoveryStore>();

  constructor(private readonly context: vscode.ExtensionContext) {}

  release(binding: ChatBinding) {
    this.stores.get(binding)?.release();
    this.stores.delete(binding);
  }

  handle(message: BridgeMessage, binding: ChatBinding) {
    const data = requestObject(message.content);
    if (!data || !queueId(data.requestId)) return false;
    const { requestId, action } = data;
    const reply = (detail: object) => message.webview.postMessage({
      type:'queue-recovery-response', detail:{ requestId, ...detail },
    });
    try {
      const cwd = trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
      requireQueue(cwd && message.webview === binding.page.view && binding.sessionId
        && data.provider === binding.provider && data.sessionId === binding.sessionId, 'STALE_BINDING');
      const storage = this.context.storageUri?.fsPath;
      requireQueue(storage, 'QUEUE_STORAGE_UNAVAILABLE');
      let store = this.stores.get(binding);
      if (action === 'bind' && store?.session !== binding.sessionId) {
        this.release(binding);
        store = new QueueRecoveryStore(storage, cwd, binding.provider, binding.sessionId);
        this.stores.set(binding, store);
      }
      requireQueue(store && store.session === binding.sessionId &&
        (action === 'bind' || data.owner === store.owner), 'STALE_BINDING');
      reply({ ok:true, ...store.run(data) });
      return true;
    } catch (error) {
      reply({ ok:false, error:error instanceof QueueError ? error.message : 'QUEUE_BACKUP_FAILED' });
      return false;
    }
  }
}
