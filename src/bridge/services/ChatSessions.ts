import { PageChannel } from './PageChannel';
import { randomUUID } from 'crypto';
import type { Webview } from 'vscode';
import type { RuntimeProviderId } from '../types';
import type { SessionTemplate } from '../../sessionTemplate';

export interface ChatBinding {
  readonly page: PageChannel;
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
  title?: string;
  manualTitle?: boolean;
}

interface Request {
  readonly binding: ChatBinding;
  readonly event: string;
  readonly chat: boolean;
  readonly sent: Readonly<{ sessionId: string; model: string; permissionMode: string }>;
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
    if (binding.page.open(epoch)) this.aliases.set(binding.page.view, binding);
  }

  get pages() { return this.bindings.values(); }
  get size() { return this.bindings.size; }

  register(webview: Webview, workspace: string, cwd: string, mode: string, effort: string, template?: SessionTemplate) {
    const existing = this.get(webview);
    if (existing) return existing;
    const binding: ChatBinding = {
      page: new PageChannel(webview), panelId: randomUUID(), webview, generation: 1, workspace, cwd: template?.cwd || cwd,
      provider: template?.provider ?? 'claude', model: template?.model ?? '',
      mode: template?.permissionMode || mode, effort: template?.reasoningEffort ?? effort,
      sessionId: '', status: 'Idle',
    };
    this.bindings.set(webview, binding);
    return binding;
  }

  replace(old: ChatBinding, provider: RuntimeProviderId, sessionId = '', workspace = old.workspace, cwd = old.cwd) {
    const next: ChatBinding = {
      page: old.page, panelId: old.panelId, webview: old.webview, generation: old.generation + 1,
      workspace, cwd, provider, sessionId, status: 'Idle',
      model: provider === old.provider ? old.model : '',
      mode: provider === old.provider ? old.mode : 'default', effort: old.effort,
    };
    next.page.resetBinding();
    this.aliases.set(next.page.view, next);
    this.bindings.set(old.webview, next);
    return next;
  }

  close(webview: Webview) {
    this.get(webview)?.page.close();
    this.bindings.delete(webview);
  }

  track(id: string, event: string, binding: ChatBinding, params: Record<string, unknown>) {
    const model = typeof params.model === 'string' ? params.model : binding.model;
    const permissionMode = typeof params.permissionMode === 'string' ? params.permissionMode : binding.mode;
    const sessionId = binding.sessionId;
    const sent = Object.freeze({ sessionId, model, permissionMode });
    const chat = isSend(event);
    this.requests.set(id, { binding, event, chat, sent, sessionId, model });
    if (chat) binding.titleRequest = id;
  }

  request(id: string) {
    const request = this.requests.get(id);
    return request && this.get(request.binding.webview) === request.binding ? request : undefined;
  }

  owner(id: string) {
    const request = this.request(id);
    return request?.chat ? request.binding.webview : undefined;
  }

  ids(binding: ChatBinding, chatOnly = false) {
    const ids: string[] = [];
    for (const [id, request] of this.requests) {
      if (request.binding === binding && (!chatOnly || request.chat)) ids.push(id);
    }
    return ids;
  }

  busy(provider: string, sessionId: string) {
    for (const request of this.requests.values()) {
      if (request.chat && request.binding.provider === provider
        && (!request.sessionId || request.sessionId === sessionId)) return true;
    }
    return false;
  }

  finish(id: string) {
    this.requests.delete(id);
  }

  titleOwner(id: unknown, sessionId: unknown, title: string) {
    if (typeof id !== 'string' || !sessionId || !title) return;
    for (const binding of this.pages) {
      if (binding.titleRequest === id && binding.sessionId === sessionId && !binding.manualTitle && binding.title !== title) {
        binding.title = title;
        binding.page.setTitle?.(title);
        return binding.page.view;
      }
    }
  }
}
