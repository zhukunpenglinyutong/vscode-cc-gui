import { randomUUID, createHash } from 'crypto';
import type { ExtensionContext } from 'vscode';
import { callWindowArgs, callWindowFunction } from '../handlers/helpers';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from './ChatSessions';
import { requestObject } from './chatRequest';
import { claudeConfigDirectory } from './claudeConfigDirectory';
import { isRecord } from './fileUndoPlan';
import { isRuntimeProvider, type RuntimeProviderId } from '../../cli/cliTools';
import { dshEndpoint } from './DshSettingsStore';
import { cliHistoryRoot } from './CliHistoryFiles';
import { isValidSessionId } from './historyEntrypoint';

export type HistorySnapshot = { rows: Record<string, unknown>[]; title: string; generated?: boolean; model?: string; archived?: boolean };
type Job = { requestId: string; generation: number; startup: boolean; messageCount: number };
type Status = 'unloaded' | 'loading' | 'cancelled' | 'timeout' | 'missing' | 'failed' | 'loaded';
const preferences = new Map([
  ['load_history_on_startup', 'loadHistoryOnStartup'],
  ['history_load_timeout', 'historyLoadTimeoutSeconds'],
  ['session_git_repository_matching_enabled', 'sessionGitRepositoryMatchingEnabled'],
]);

type Location = Pick<ChatBinding, 'workspace' | 'cwd' | 'dshEndpoint'>;

function scope(binding: Location, provider: RuntimeProviderId) {
  const root = provider === 'claude' ? claudeConfigDirectory()
    : provider === 'codex' ? process.env.CODEX_HOME
    : provider === 'dsh' ? binding.dshEndpoint ?? dshEndpoint() : cliHistoryRoot(provider);
  return createHash('sha256').update(JSON.stringify([binding.workspace,binding.cwd,provider,root])).digest('hex');
}

const validTimeout = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 5 && n <= 120;
const key = (panel: string) => 'ccg.resume.' + panel;

export class HistoryRecovery {
  private sequence = 0;
  private readonly jobs = new WeakMap<ChatBinding, Job>();
  constructor(private readonly context: ExtensionContext) {}

  get options() {
    const state = this.context.globalState;
    const seconds = state.get<unknown>('ccg.history_load_timeout');
    return { loadHistoryOnStartup: state.get('ccg.load_history_on_startup', true) === true,
      historyLoadTimeoutSeconds: validTimeout(seconds) ? seconds : 30,
      sessionGitRepositoryMatchingEnabled: state.get<unknown>('ccg.session_git_repository_matching_enabled') === true };
  }

  preference(message: BridgeMessage) {
    const { event, content, confirmed, webview } = message;
    const name = event.slice(4);
    const field = preferences.get(name);
    if (!field || !/^(get|set)_/.test(event)) return;
    const data = requestObject(content);
    if (event.startsWith('get_')) {
      if (!data || typeof data.requestId !== 'string' || data.requestId.length > 128) return false;
      webview.postMessage({ type:'history_preferences', requestId:data.requestId, ...this.options });
      return true;
    }
    const value = data?.[field];
    if (!confirmed || (name === 'history_load_timeout' ? !validTimeout(value) : typeof value !== 'boolean')) return false;
    return this.context.globalState.update('ccg.' + name,value).then(()=>true,()=>false);
  }

  /** A serialized panel holds a lookup key only. Never resume an ID, path or provider supplied by the page. */
  bookmark(binding: Location, state: unknown) {
    if (!isRecord(state) || typeof state.ccguiPanel !== 'string' || !/^[a-f0-9-]{36}$/.test(state.ccguiPanel)) return;
    const item = this.context.workspaceState?.get<unknown>(key(state.ccguiPanel));
    if (!isRecord(item) || (typeof item.provider !== 'string' || !isRuntimeProvider(item.provider))
      || typeof item.id !== 'string' || !isValidSessionId(item.id)) return;
    try {
      if (item.scope === scope(binding,item.provider)) return { id:item.id, provider:item.provider };
    } catch { /* A missing configuration root cannot authorize an automatic restore. */ }
  }

  async remember(binding: ChatBinding) {
    if (!this.context.workspaceState) return;
    const id = binding.sessionId || binding.resumeId;
    try {
      await this.context.workspaceState.update(key(binding.panelId), id
        ? { id, provider:binding.provider, scope:scope(binding,binding.provider) } : undefined);
    } catch {
      callWindowArgs(binding.page.view,'addToast',['Could not save the session bookmark. Reopen it from history.','error']);
    }
  }

  private publish(binding: ChatBinding, status: Status, errorCode?: string) {
    const job = this.jobs.get(binding);
    if (!job) return;
    callWindowFunction(binding.page.view,'updateStartupHistoryLoadState',{
      ...job, sessionId:binding.sessionId, status, errorCode,
      retryable: !!binding.resumeId && job.startup && ['failed','timeout','cancelled'].includes(status),
    });
    if (status !== 'loading') this.jobs.delete(binding);
  }

  ready(binding: ChatBinding) {
    if (!binding.resumeId) return false;
    if (binding.explicitResume || this.options.loadHistoryOnStartup) return true;
    this.jobs.set(binding,{ requestId:randomUUID(),generation:++this.sequence,startup:true,messageCount:0 });
    this.publish(binding,'unloaded');
    return false;
  }

  cancel(binding: ChatBinding, requestId: string) {
    if (!binding.cancelTransition || this.jobs.get(binding)?.requestId !== requestId) return false;
    binding.cancelTransition();
    return true;
  }

  supersede(binding: ChatBinding) {
    binding.cancelTransition?.();
    binding.cancelTransition = undefined;
    // Input may still be rejected. Keep the bookmark until a new session claims this page.
    this.publish(binding,'failed','HISTORY_LOAD_SUPERSEDED');
  }

  rendered(binding: ChatBinding) {
    if (binding.history === 'rendered' && !binding.cancelTransition) this.publish(binding,'loaded');
  }

  async read(binding: ChatBinding, startup: boolean, read: (signal: AbortSignal) => Promise<HistorySnapshot | undefined>) {
    binding.cancelTransition?.();
    const view = binding.page.view;
    const job = { requestId:randomUUID(), generation:++this.sequence, startup, messageCount:0 };
    this.jobs.set(binding,job);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    binding.cancelTransition = cancel;
    const deadline = this.options.historyLoadTimeoutSeconds * 1000;
    const expires = Date.now() + deadline;
    const timeout = setTimeout(cancel,deadline);
    const cancelled = new Promise<undefined>(resolve =>
      controller.signal.addEventListener('abort',()=>resolve(undefined),{once:true}));
    this.publish(binding,'loading');
    try {
      const snapshot = await Promise.race([read(controller.signal), cancelled]);
      if (binding.page.view !== view || this.jobs.get(binding) !== job || binding.cancelTransition !== cancel) return;
      if (Date.now() >= expires) this.publish(binding,'timeout');
      else if (controller.signal.aborted) this.publish(binding,'cancelled');
      else if (!snapshot) this.publish(binding,'failed','unreadable');
      else {
        if (!startup) this.jobs.delete(binding);
        else job.messageCount = snapshot.rows.length;
        return snapshot;
      }
    } catch (error) {
      if (binding.page.view === view && this.jobs.get(binding) === job) {
        const code = isRecord(error) ? error.code : undefined;
        const denied = code === 'EACCES' || code === 'EPERM';
        this.publish(binding,code === 'ENOENT' ? 'missing' : 'failed',denied ? 'denied' : 'unreadable');
      }
    } finally {
      clearTimeout(timeout);
      cancel();
      if (binding.cancelTransition === cancel) binding.cancelTransition = undefined;
    }
  }
}
