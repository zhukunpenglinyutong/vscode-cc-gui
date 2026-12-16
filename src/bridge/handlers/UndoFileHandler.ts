import type { BridgeHandler, BridgeMessage } from '../types';
import type { FileUndoService } from '../services/FileUndoService';
import { isRecord } from '../services/fileUndoPlan';
import { parseJson, postJson } from './helpers';

export class UndoFileHandler implements BridgeHandler {
  readonly supportedEvents = ['undo_file_changes', 'undo_all_file_changes'] as const;

  constructor(private readonly service: FileUndoService) {}

  async handle({ event, content, webview }: BridgeMessage): Promise<boolean> {
    const batch = event === 'undo_all_file_changes';
    if (!batch && event !== 'undo_file_changes') return false;

    const type = batch ? 'undo_all_file_result' : 'undo_file_result';
    const request = parseJson<unknown>(content, null);
    const fields: Record<string, unknown> = isRecord(request) ? request : {};
    const { sessionId, provider, requestId, files } = fields;
    if (typeof requestId !== 'string' || !requestId || typeof sessionId !== 'string' || !sessionId
      || typeof provider !== 'string' || !provider) {
      postJson(webview, type, {
        requestId: typeof requestId === 'string' ? requestId : undefined,
        success: false, status: 'failed', error: 'Missing undo request or session. Review the diff.',
      });
      return true;
    }

    const scope = { webview, sessionId, provider };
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
