import { cliEnabled } from '../../cli/cliTools';
import { realpathSync } from 'fs';
import * as vscode from 'vscode';
import { callWindowFunction } from '../handlers/helpers';
import type { BridgeMessage } from '../types';
import type { ChatBinding, ChatSessions } from './ChatSessions';
import { chatSurface, revealChat } from './ChatNotifications';
import { trustedClaudeDirectory } from './ClaudeRuntime';
import { requestObject } from './chatRequest';
import { isValidSessionId } from './historyEntrypoint';
import { saveExport } from './reviewExport';
import { reviewSelection, type ReviewSnapshot } from './reviewSelection';

type Row = Record<string, unknown>;
type ReadHistory = (binding: ChatBinding, id: string, signal: AbortSignal) =>
  Promise<{ rows: Row[]; title: string } | undefined>;
type Draft = { snapshot: ReviewSnapshot; settle?: (received: boolean) => void };
type Owner = { binding: ChatBinding; view: vscode.Webview };

const enabledKey = 'markdownReview.enabled';
const retrySelection = 'The document or selection changed. Select the Markdown text again.';
const retryExport = 'Export failed. Check permissions and choose a new local filename.';
const retryTarget = 'The chat changed. Check the draft in the selected chat before retrying.';

function enabled() {
  return vscode.workspace.getConfiguration('ccGui').get(enabledKey, true) === true;
}

function identity(binding: ChatBinding) {
  return { targetId: binding.panelId, targetEpoch: String(binding.page.bindingGeneration) };
}

function trusted(binding: ChatBinding) {
  return (binding.provider === 'claude' || binding.provider === 'codex' || cliEnabled(binding.provider))
    && !!trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
}

function deliver(binding: ChatBinding, snapshot: ReviewSnapshot) {
  callWindowFunction(binding.page.view, 'addArtifactReview', { ...identity(binding), ...snapshot });
}

function warn(reason: string) {
  void vscode.window.showWarningMessage(reason);
  return false;
}

/** The host owns frozen selections for one chat binding. A JS reload can request
 * those snapshots again. A queued or removed snapshot can never be replayed. */
export class MarkdownReviews {
  private readonly drafts = new WeakMap<ChatBinding, Map<string, Draft>>();
  private readonly ready = new WeakMap<ChatBinding, vscode.Webview>();
  private readonly exports = new WeakMap<ChatBinding, AbortController>();
  private configuring = false;

  constructor(private readonly sessions: ChatSessions, private readonly readHistory: ReadHistory) {}

  handle(message: BridgeMessage, binding: ChatBinding) {
    if (message.webview !== binding.page.view || this.sessions.get(message.webview) !== binding) return false;
    switch (message.event) {
      case 'artifact_review_ready':
        if (!trusted(binding)) return false;
        if (this.ready.get(binding) !== message.webview) this.exports.get(binding)?.abort();
        this.ready.set(binding, message.webview);
        callWindowFunction(message.webview, 'setArtifactReviewTarget', identity(binding));
        this.drafts.get(binding)?.forEach(entry => deliver(binding, entry.snapshot));
        return true;
      case 'artifact_review_ack':
        return this.acknowledge(binding, message.content);
      case 'get_markdown_review_config':
      case 'set_markdown_review_config':
        return this.configure(message, binding);
      case 'export_session':
      case 'save_json':
      case 'save_markdown':
        return this.exportSession(message, binding);
    }
  }

  release(binding: ChatBinding) {
    this.ready.delete(binding);
    this.drafts.get(binding)?.forEach(entry => entry.settle?.(false));
    this.drafts.delete(binding);
    this.exports.get(binding)?.abort();
    this.exports.delete(binding);
  }

  private current({ binding, view }: Owner) {
    return this.sessions.get(view) === binding && binding.page.view === view && trusted(binding);
  }

  private async choose(root?: string) {
    const choices = [];
    for (const binding of this.sessions.pages) {
      const view = binding.page.view;
      if (!trusted(binding) || this.ready.get(binding) !== view) continue;
      if (root ? (binding.codexArchived || binding.cancelTransition || root !== realpathSync(binding.workspace))
        : !this.received(binding).length) continue;
      choices.push({
        label: chatSurface(binding.webview) || binding.panelId.slice(0, 8),
        description: binding.provider + ' · ' + (binding.sessionId || 'New chat'),
        detail: binding.title, binding, view,
      });
    }
    if (!choices.length) {
      warn(root ? 'Open a writable CC GUI chat in the same workspace first.' : 'Add a review to a chat draft first.');
      return;
    }
    return vscode.window.showQuickPick(choices, { title: 'Select a CC GUI chat', ignoreFocusOut: true });
  }

  async comment() {
    try {
      if (!enabled()) return warn('Enable Markdown review in CC GUI settings first.');
      const anchor = reviewSelection(vscode.window.activeTextEditor);
      if (!anchor) return warn('Select up to 32,000 characters in a trusted workspace Markdown file.');
      const comment = await vscode.window.showInputBox({
        title: 'Comment on Markdown selection', prompt: 'Add a comment to a draft. Review it in chat before sending.',
        ignoreFocusOut: true,
        validateInput: text => text.trim() && text.length <= anchor.limit ? undefined : 'Enter 1–32,000 characters.',
      });
      if (!comment) return false;
      const target = await this.choose(anchor.root);
      if (!target) return false;
      if (!this.current(target) || target.binding.cancelTransition || !enabled()) return warn(retryTarget);
      const snapshot = anchor.resolve(comment);
      if (!snapshot) return warn(retrySelection);
      if ((this.drafts.get(target.binding)?.size ?? 0) >= 500) return warn('Remove or send some review drafts first.');
      if (!await this.handoff(target.binding, snapshot)) {
        return warn('Review delivery unconfirmed. Check the selected chat before retrying.');
      }
      if (this.current(target)) revealChat(target.binding.webview, target.view);
      return true;
    } catch {
      return warn(retrySelection);
    }
  }

  private handoff(binding: ChatBinding, snapshot: ReviewSnapshot) {
    const entries = this.drafts.get(binding) ?? new Map<string, Draft>();
    this.drafts.set(binding, entries);
    return new Promise<boolean>(resolve => {
      const draft: Draft = { snapshot };
      const timer = setTimeout(() => draft.settle?.(false), 10_000);
      draft.settle = received => {
        clearTimeout(timer);
        delete draft.settle;
        if (!received) entries.delete(snapshot.id);
        resolve(received);
      };
      entries.set(snapshot.id, draft);
      try { deliver(binding, snapshot); }
      catch { draft.settle?.(false); }
    });
  }

  private acknowledge(binding: ChatBinding, content: string) {
    const data = requestObject(content);
    const entries = this.drafts.get(binding);
    if (!data || !entries || typeof data.id !== 'string' || data.targetId !== binding.panelId
        || data.targetEpoch !== identity(binding).targetEpoch || !Array.isArray(data.annotationIds)) return false;
    const draft = entries.get(data.id);
    if (!draft) return false;
    const { annotationIds, status } = data;
    const matches = annotationIds.length === 1 && annotationIds[0] === draft.snapshot.annotations[0].id;
    if (status === 'removed' && (!annotationIds.length || matches)) {
      draft.settle?.(false);
      entries.delete(data.id);
      return true;
    }
    if (!matches || (status !== 'received' && status !== 'queued')) return false;
    draft.settle?.(true);
    if (status === 'queued') entries.delete(data.id);
    return true;
  }

  private received(binding: ChatBinding) {
    return Array.from(this.drafts.get(binding)?.values() ?? [])
      .filter(entry => !entry.settle).map(entry => entry.snapshot);
  }

  async exportDraft() {
    try {
      const target = await this.choose();
      if (!target) return false;
      const reviews = this.received(target.binding);
      const current = () => this.current(target) && reviews.length > 0
        && reviews.every(snapshot => this.drafts.get(target.binding)?.has(snapshot.id));
      if (!current()) return warn(retryTarget);
      const result = await saveExport({ reviews }, target.binding.workspace, current);
      if (result === 'cancelled') return false;
      return result === 'saved' || warn(result === 'stale' ? retryTarget : retryExport);
    } catch {
      return warn(retryExport);
    }
  }

  private async exportSession(message: BridgeMessage, binding: ChatBinding) {
    const data = requestObject(message.content);
    const { sessionId } = data ?? {};
    if (!message.confirmed || !trusted(binding) || data?.provider !== binding.provider
      || typeof sessionId !== 'string' || !isValidSessionId(sessionId) || this.exports.has(binding)) return false;
    const owner = { binding, view: message.webview };
    const task = new AbortController();
    const current = () => !task.signal.aborted && this.current(owner);
    this.exports.set(binding, task);
    const timeout = setTimeout(() => {
      if (current()) {
        message.reply?.(false, 'timeout');
        warn('Export timed out. Choose Export again to retry.');
      }
      task.abort();
    }, 28_000);
    const cancelled = new Promise<undefined>(resolve => {
      task.signal.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    try {
      const history = await Promise.race([this.readHistory(binding, sessionId, task.signal), cancelled]);
      if (!current()) return false;
      if (!history?.rows.length) return warn('History unavailable. Refresh the selected chat and retry.');
      const format = message.event === 'save_json' ? 'json' : message.event === 'save_markdown' ? 'md' : undefined;
      const output = { sessionId, provider: binding.provider, title: history.title, messages: history.rows };
      const result = await Promise.race([saveExport(output, binding.workspace, current, format), cancelled]);
      if (!result || !current()) return false;
      if (result === 'saved') return true;
      message.reply?.(false, result);
      return result === 'cancelled' ? false : warn(result === 'stale' ? retryTarget : retryExport);
    } catch {
      return warn(retryExport);
    } finally {
      clearTimeout(timeout);
      task.abort();
      if (this.exports.get(binding) === task) this.exports.delete(binding);
    }
  }

  private async configure(message: BridgeMessage, binding: ChatBinding) {
    const publish = (success: boolean) => {
      callWindowFunction(message.webview, 'setMarkdownReviewConfig', {
        enabled: enabled(), autoAddToChat: false, autoDeleteAffected: false,
        persist: false, submitShortcut: 'enter', error: !success,
      });
      return success;
    };
    if (message.event === 'get_markdown_review_config') return publish(true);
    const data = requestObject(message.content);
    if (!message.confirmed || !trusted(binding) || this.configuring || !data
      || Object.keys(data).length !== 1 || typeof data.enabled !== 'boolean') return publish(false);
    const before = enabled();
    if (data.enabled === before) return publish(true);
    this.configuring = true;
    const deadline = Date.now() + 28_000;
    try {
      const action = data.enabled ? 'Enable' : 'Disable';
      const choice = await vscode.window.showWarningMessage(action + ' Markdown reviews for this workspace?',
        { modal: true }, action);
      if (choice !== action || Date.now() >= deadline || !this.current({ binding, view: message.webview }) || enabled() !== before) return publish(false);
      await vscode.workspace.getConfiguration('ccGui').update(enabledKey, data.enabled, vscode.ConfigurationTarget.Workspace);
      return publish(enabled() === data.enabled);
    } catch {
      return publish(false);
    } finally {
      this.configuring = false;
    }
  }
}
