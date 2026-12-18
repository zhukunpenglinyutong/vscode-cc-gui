import type { BridgeMessage } from '../types';
import type { ChatBinding } from './ChatSessions';
import type { CodexHistory } from './CodexHistory';
import type { HistoryService } from './HistoryService';
import { requestObject } from './chatRequest';
import { parseAnnotation } from './historyAnnotations';
import { isHumanUserMessage } from './historyPrompt';
import { evidenceOwner } from './PageChannel';

// Only a proposal. Never append an aiTitle to a CLI-owned file or send history
// to a model just to rename a row. A later manual name always takes priority.
function suggest(rows: Record<string, unknown>[]) {
  const prompts: string[] = [];
  for (const row of rows) {
    if (!isHumanUserMessage(row) || typeof row.content !== 'string') continue;
    const line = row.content.trim().split(/\r?\n/,1)[0].replace(/\s+/g,' ');
    if (line) prompts.push(Array.from(line.slice(0,100)).slice(0,36).join(''));
  }
  const first = prompts[0];
  const last = prompts.at(-1);
  return first && last && first !== last ? first + ' · ' + last : first;
}

type Result = { title?: string; generated: boolean; sessionId: string };
/** One queue per extension host. A Memento update replaces its entire scope.
 * Reads that can take seconds happen outside the queue and recheck ownership inside. */
export class PreviewAnnotations {
  private tail: Promise<void> = Promise.resolve();

  async change(message: BridgeMessage, binding: ChatBinding, history: HistoryService, native: CodexHistory,
    trusted: () => boolean): Promise<Result | undefined> {
    const { content, event, webview } = message;
    const data = requestObject(content);
    if (!data || !message.confirmed || data.provider !== binding.provider) return;
    const input = parseAnnotation(content);
    const { id, listId } = input;
    const owner = () => {
      if (!trusted() || !evidenceOwner(webview) || webview !== binding.page.view) return false;
      if (!listId) return id === binding.sessionId && !binding.codexArchived;
      if (binding.provider === 'claude') return history.verifiesClaudeAnnotation(webview, id, listId);
      if (binding.provider !== 'codex') return history.cli.listed(binding,id,listId);
      const row = native.listed(binding,id);
      return row?.listId === listId && !row.archived;
    };
    if (!owner()) return;
    const generated = event === 'regenerate_session_title';
    const favorite = event === 'toggle_favorite' || event === 'toggle_favorite_session';
    const title = generated ? await this.generate(data.requestId, binding, history, id) : input.title;
    if (!favorite && (typeof title !== 'string' || !title.trim() || title.length > 256)) return;
    const commit = this.tail.then(async () => {
      if (!owner()) return;
      const store = history.annotations(binding.provider);
      if (favorite && data.expectedFavorite !== !!store.read().favorites[id]) return;
      if (generated && (store.read().vscTitles[id] || history.hasManualClaudeTitle(id)
          || (binding.sessionId === id && binding.titleSource === 'manual'))) return;
      const action = favorite ? 'toggle_favorite' : generated ? 'generate_title' : 'update_history_title';
      await store.apply(action, { ...input, title });
      if (binding.page.view !== webview || !evidenceOwner(webview)) return;
      if (generated) webview.postMessage({ type:'history_title', sessionId:id, requestId:data.requestId, title });
      return { sessionId:id, generated, title: !favorite && typeof title === 'string' ? title : undefined };
    });
    this.tail = commit.then(()=>{},()=>{ /* The caller receives this failure. Keep other rows writable. */ });
    return commit;
  }

  private async generate(requestId: unknown, binding: ChatBinding, history: HistoryService, id: string) {
    if (binding.provider !== 'claude' || typeof requestId !== 'string' || !requestId || requestId.length > 128) return;
    const controller = new AbortController();
    const deadline = setTimeout(()=>controller.abort(),25000);
    try {
      const snapshot = await history.readClaudePreview(id,controller.signal);
      if (snapshot && !controller.signal.aborted) return suggest(snapshot.rows);
    } finally {
      clearTimeout(deadline);
    }
  }
}
