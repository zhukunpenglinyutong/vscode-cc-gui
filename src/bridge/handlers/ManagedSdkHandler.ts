import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from '../services/ChatSessions';
import { requestObject } from '../services/chatRequest';
import { evidenceOwner } from '../services/PageChannel';
import { changeSdk, SdkError, sdkNpm, sdkProfile, sdkVersions } from '../services/ManagedSdk';

const offline = () => process.env.CCGUI_OFFLINE === '1' || !!process.env.CCGUI_OFFLINE_PREVIEW;
interface Request {
  id: string;
  controller: AbortController;
  preview?: { revision: string; profile: ReturnType<typeof sdkProfile> };
}

function dirty(target: string) {
  return vscode.workspace.textDocuments.some(doc => {
    if (!doc.isDirty || doc.uri.scheme !== 'file') return false;
    const name = doc.uri.fsPath;
    const part = relative(target, existsSync(name) ? realpathSync(name) : name);
    return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
  });
}

async function consent(current: string | null, next: string | null, signal: AbortSignal) {
  const zh = vscode.env.language.startsWith('zh');
  const yes = zh ? '确认' : 'Confirm';
  const absent = zh ? '未安装' : 'Not installed';
  const prompt = 'Claude Agent SDK · ' + (current || absent) + ' → ' + (next || absent);
  const detail = [
    '~/.codemoss/dependencies/claude-sdk',
    next ? 'https://registry.npmjs.org/ · @anthropic-ai/claude-agent-sdk@' + next : '',
    zh ? '旧版将改名保留。请先结束其他窗口的任务，操作完成后重新加载窗口。'
      : 'The previous SDK will be retained. End tasks in other windows first. Reload the window afterwards.',
  ].filter(Boolean).join('\n');
  let expire: ReturnType<typeof setTimeout> | undefined;
  const cancel = new Promise<undefined>(resolve => {
    expire = setTimeout(() => resolve(undefined), 60_000);
    signal.addEventListener('abort', () => resolve(undefined), { once: true });
  });
  try {
    if (await Promise.race([cancel, vscode.window.showWarningMessage(prompt, { modal: true, detail }, yes)]) !== yes) {
      throw new SdkError('cancelled');
    }
  } finally {
    clearTimeout(expire);
  }
}

function requestedVersion(data: Record<string, unknown>) {
  const fields = Object.keys(data).length;
  if (fields === 3 && data.action === 'remove') return null;
  if (fields === 4 && data.action === 'install' && typeof data.version === 'string'
    && sdkVersions.includes(data.version)) return data.version;
  throw new SdkError('invalid');
}

export class ManagedSdkHandler {
  private readonly pages = new WeakMap<vscode.Webview, Request>();
  private active?: Request;

  constructor(_context: vscode.ExtensionContext, private readonly busy: () => boolean, private readonly tool = sdkNpm) {}

  release(view: vscode.Webview) {
    this.pages.get(view)?.controller.abort();
    this.pages.delete(view);
  }

  handle(message: BridgeMessage, binding: ChatBinding): Promise<boolean> | undefined {
    if (message.event !== 'managed_sdk') return;
    const data = requestObject(message.content);
    if (!data || typeof data.requestId !== 'string' || !/^[\w-]{1,100}$/.test(data.requestId)) return Promise.resolve(false);
    const view = message.webview;
    if (data.action === 'cancel') {
      if (binding.page.view === view && this.pages.get(view)?.id === data.target) this.release(view);
      return Promise.resolve(true);
    }
    return this.dispatch(view, binding, data.requestId, data);
  }

  private async dispatch(view: vscode.Webview, binding: ChatBinding, id: string, data: Record<string, unknown>) {
    const previous = this.pages.get(view)?.preview;
    this.release(view);
    const request: Request = { id, controller: new AbortController() };
    this.pages.set(view, request);
    const current = () => this.pages.get(view) === request && binding.page.view === view && !!evidenceOwner(view);
    const reply = (status: string, fields = {}) => view.postMessage({ type: 'managed_sdk_result', requestId: id, status, ...fields });
    try {
      if (!current()) return false;
      if (!vscode.workspace.isTrusted || vscode.env.remoteName) throw new SdkError('untrusted');
      let backup: string | undefined;
      if (data.action !== 'read') {
        if (!previous || data.revision !== previous.revision) throw new SdkError('changed');
        const next = requestedVersion(data);
        if (next === previous.profile.version) throw new SdkError('invalid');
        backup = await this.mutate(previous.profile, next, request, current);
      }
      if (!current()) return false;
      const profile = sdkProfile();
      const revision = randomUUID();
      request.preview = { profile, revision };
      await reply('success', {
        version: profile.version, versions: sdkVersions, revision, backup, offline: offline(), busy: this.busy(),
      });
      return true;
    } catch (error) {
      if (current()) await reply(error instanceof SdkError ? error.message : 'failed');
      return false;
    } finally {
      if (this.active === request) this.active = undefined;
    }
  }

  private async mutate(profile: ReturnType<typeof sdkProfile>, version: string | null, request: Request, current: () => boolean) {
    const { signal } = request.controller;
    const authorize = () => {
      if (!current() || signal.aborted) throw new SdkError('cancelled');
      if (!vscode.workspace.isTrusted || vscode.env.remoteName) throw new SdkError('untrusted');
      if (offline()) throw new SdkError('offline');
      if (this.busy() || this.active && this.active !== request) throw new SdkError('busy');
      if (dirty(profile.target)) throw new SdkError('changed');
    };
    authorize();
    this.active = request;
    await consent(profile.version, version, signal);
    return changeSdk(profile, version, authorize, signal, this.tool);
  }
}
