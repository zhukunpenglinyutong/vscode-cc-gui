import type { BridgeHandler, BridgeMessage } from '../types';
import type { FileUndoService } from '../services/FileUndoService';
import type { ChatBinding } from '../services/ChatSessions';
import { requestObject } from '../services/chatRequest';
import { postJson } from './helpers';

export class UndoFileHandler implements BridgeHandler {
  readonly supportedEvents = ['undo_file_changes', 'undo_all_file_changes'] as const;

  constructor(private readonly service: FileUndoService,
    private readonly bindingFor?: (view: BridgeMessage['webview']) => ChatBinding | undefined) {}

  async handle({ event, content, webview }: BridgeMessage, binding = this.bindingFor?.(webview)): Promise<boolean> {
    const batch = event === 'undo_all_file_changes';
    if (!batch && event !== 'undo_file_changes') return false;

    const type = batch ? 'undo_all_file_result' : 'undo_file_result';
    const request = requestObject(content) ?? {};
    const { sessionId, provider, requestId, files } = request;
    if (typeof requestId !== 'string' || !requestId || typeof sessionId !== 'string' || !sessionId
      || typeof provider !== 'string' || !provider) {
      postJson(webview, type, {
        requestId: typeof requestId === 'string' ? requestId : undefined,
        success: false, status: 'failed', error: 'Missing undo request or session. Review the diff.',
      });
      return !binding;
    }

    if (this.bindingFor && !binding) return false;
    const scope = { webview, sessionId, provider, binding };
    if (batch) {
      if (!Array.isArray(files) || !files.length) {
        postJson(webview, type, { requestId, success: false, results: [], error: 'No files to undo.' });
        return true;
      }
      const results = [];
      for (const item of files) results.push(await this.service.undo(scope, item));
      const count = results.filter(result => result.success).length;
      postJson(webview, type, { requestId, results, success: count === results.length, count });
    } else {
      postJson(webview, type, { requestId, ...await this.service.undo(scope, request) });
    }
    return true;
  }
}
