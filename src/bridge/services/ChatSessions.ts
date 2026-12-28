import type { ContextUsage } from './ContextUsage';
import { PageChannel } from './PageChannel';
import { randomUUID } from 'crypto';
import type { Webview } from 'vscode';
import type { RuntimeProviderId } from '../types';
import type { SessionTemplate } from '../../sessionTemplate';

export interface ChatBinding {
  readonly page: PageChannel;
  turns?: import('./HistoryTurns').HistoryTurns;
  resumeId?: string;
  explicitResume?: boolean;
  history?: 'committed' | 'rendered';
  readonly panelId: string;
  readonly webview: Webview;
  readonly generation: number;
  readonly workspace: string;
  readonly cwd: string;
  readonly provider: RuntimeProviderId;
  model: string;
  mode: string;
  effort: string;
  sessionId: string;
  status: string;
  titleRequest?: string;
  followUpId?: string;
  supplierId?: string;
  activeSupplier?: Readonly<import('./sessionSupplierCatalog').SupplierRoute>;
  geminiSandbox?: boolean;
  sandboxRejected?: boolean;
  ompApprovalMode?: string;
  dshEndpoint?: string;
  dshPreset?: string;
  cliOptionPending?: boolean;
  claudeUltracode?: boolean;
  claudeThinking?: boolean;
  codexArchived?: boolean;
  codexFastMode?: 'normal' | 'fast';
  cancelTransition?: () => void;
  previousToken?: string;
  title?: string;
  titleSource?: 'generated' | 'manual';
}

export interface BindingTarget {
  sessionId?: string;
  workspace?: string;
  cwd?: string;
  initialProvider?: boolean;
  token?: string;
}

interface Request {
  readonly binding: ChatBinding;
  readonly event: string;
  readonly chat: boolean;
  phase: 'pending' | 'running' | 'ending' | 'stopping';
  resolve?: (accepted: boolean, code?: 'send_cancelled') => void;
  timer?: ReturnType<typeof setTimeout>;
  failure?: string;
  contextUsage?: ContextUsage;
  readonly sent: Readonly<{ sessionId: string; model: string; permissionMode: string; supplierId?: string }>;
  sessionId: string;
  model: string;
}

export function isSend(event: string) {
  return event === 'send_message' || event === 'send_message_with_attachments';
}

export function inputKey(workspace: string, provider: string, sessionId: string) {
  return JSON.stringify([workspace, provider, sessionId]);
}

/** The panel persists across reloads. Switching sessions replaces its binding, never its neighbours. */
export class ChatSessions {
  constructor(private readonly onClaim?: (binding: ChatBinding) => void) {}

  private readonly bindings = new Map<Webview, ChatBinding>();
  private readonly aliases = new WeakMap<Webview, ChatBinding>();
  private readonly requests = new Map<string, Request>();

  get(webview?: Webview) {
    if (!webview) return;
    const binding = this.bindings.get(webview) ?? this.aliases.get(webview);
    return binding && (binding.webview === webview || binding.page.view === webview)
      && this.bindings.get(binding.webview) === binding ? binding : undefined;
  }

  open(binding: ChatBinding, epoch: unknown) {
    if (binding.page.open(epoch)) {
      binding.cancelTransition?.();
      // frontend_ready can start another restore before the cancelled read reaches its finally block.
      binding.cancelTransition = undefined;
      this.aliases.set(binding.page.view, binding);
    }
  }

  get pages() { return this.bindings.values(); }

  register(webview: Webview, workspace: string, cwd: string, effort: string, template?: SessionTemplate,
    source?: Webview) {
    const existing = this.get(webview);
    if (existing) return existing;
    // A new tab inherits only the channel. Its runtime restores confirmed preferences on frontend_ready.
    const provider = template?.provider ?? this.get(source)?.provider ?? 'claude';
    const binding: ChatBinding = {
      page: new PageChannel(webview), panelId: randomUUID(), webview, generation: 1, workspace, cwd: template?.cwd || cwd,
      provider, model: template?.model ?? '',
      // Legacy ccg.permission_mode was shared by every provider and has no owner.
      mode: template?.permissionMode || 'default',
      effort: template?.reasoningEffort ?? (provider === 'claude' ? effort : ''),
      sessionId: '', status: 'Idle',
    };
    this.bindings.set(webview, binding);
    return binding;
  }

  replace(old: ChatBinding, provider: RuntimeProviderId, target: BindingTarget) {
    const { sessionId = '', workspace = old.workspace, cwd = old.cwd } = target;
    const next: ChatBinding = {
      page: old.page, panelId: old.panelId, webview: old.webview, generation: old.generation + 1,
      workspace, cwd, provider, sessionId, status: 'Idle',
      model: provider === old.provider ? old.model : '',
      mode: provider === old.provider ? old.mode : 'default', effort: provider === old.provider ? old.effort : '',
    };
    // On first mount set_provider and set_model arrive in the same JS task.
    // Selecting the provider for an unused panel retires no conversation.
    if (!target.initialProvider || old.generation > 1 || old.sessionId
      || old.titleRequest || old.workspace !== workspace || old.cwd !== cwd) {
      const switchCli = old.provider !== provider && !sessionId && old.workspace === workspace && old.cwd === cwd;
      next.page.resetBinding(switchCli ? target.token : undefined);
    }
    this.aliases.set(next.page.view, next);
    this.bindings.set(old.webview, next);
    return next;
  }

  close(webview: Webview) {
    this.get(webview)?.page.close();
    this.bindings.delete(webview);
  }

  track(id: string, event: string, binding: ChatBinding, params: Record<string, unknown>, confirm = false) {
    const model = typeof params.model === 'string' ? params.model : binding.model;
    const permissionMode = typeof params.permissionMode === 'string' ? params.permissionMode : binding.mode;
    const sessionId = binding.sessionId;
    const supplierId = typeof params.supplierId === 'string' ? params.supplierId : undefined;
    const sent = Object.freeze({ sessionId, model, permissionMode, supplierId });
    const chat = isSend(event);
    const request: Request = { binding, event, chat, sent, sessionId, model, phase: confirm ? 'pending' : 'running' };
    this.requests.set(id, request);
    if (chat) {
      if (binding.provider === 'claude' || binding.provider === 'codex') {
        binding.activeSupplier = Object.freeze({ supplierId,
          supplierRevision: typeof params.supplierRevision === 'string' ? params.supplierRevision : undefined });
      }
      binding.titleRequest = id;
      binding.page.beginTurn(id);
    }
    return request;
  }

  request(id: string) {
    const request = this.requests.get(id);
    return request && this.get(request.binding.webview) === request.binding ? request : undefined;
  }

  ids(binding: ChatBinding, chatOnly = false) {
    const ids: string[] = [];
    for (const [id, request] of this.requests) {
      if (request.binding === binding && (!chatOnly || request.chat)) ids.push(id);
    }
    return ids;
  }

  interruptedChat(binding: ChatBinding) {
    for (const { binding: owner, phase, chat } of this.requests.values()) {
      if (owner === binding && chat && (phase === 'pending' || phase === 'running')) {
        const { panelId, sessionId, provider } = binding;
        return { panelId, sessionId, provider };
      }
    }
  }

  claim(request: Request, id: string) {
    if (request.sessionId && id !== request.sessionId) return false;
    if (this.hasWriter(request.binding, id, request)) return false;
    request.sessionId = request.binding.sessionId = id;
    request.binding.resumeId = undefined;
    this.onClaim?.(request.binding);
    return true;
  }

  hasWriter(binding: ChatBinding, target = binding.sessionId, except?: Request) {
    // Native background work retains the same writer after the send's done frame.
    for (const owner of this.pages) {
      if (owner.followUpId && owner !== except?.binding && (owner === binding
        || (owner.workspace === binding.workspace && owner.provider === binding.provider
          && owner.sessionId === target))) return true;
    }
    for (const request of this.requests.values()) {
      if (request === except) continue;
      const { chat, binding: owner, sessionId } = request;
      if (chat && (owner === binding || (owner.workspace === binding.workspace && owner.provider === binding.provider
        && sessionId && sessionId === target))) return true;
    }
    return false;
  }

  busy(provider: string, sessionId: string) {
    for (const binding of this.pages) {
      if (binding.followUpId && binding.provider === provider && binding.sessionId === sessionId) return true;
    }
    for (const request of this.requests.values()) {
      if (request.chat && request.binding.provider === provider
        && (!request.sessionId || request.sessionId === sessionId)) return true;
    }
    return false;
  }

  finish(id: string) {
    const request = this.requests.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    request.resolve?.(false);
    this.requests.delete(id);
  }

  titleOwner(id: unknown, sessionId: unknown, title: string) {
    if (typeof id !== 'string' || !sessionId || !title) return;
    for (const binding of this.pages) {
      if (binding.titleRequest === id && binding.sessionId === sessionId && !binding.titleSource) {
        binding.titleSource = 'generated';
        binding.title = title;
        binding.page.setTitle?.(title);
        return binding.page.view;
      }
    }
  }
}
