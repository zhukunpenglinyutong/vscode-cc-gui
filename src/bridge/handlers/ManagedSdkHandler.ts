import * as vscode from 'vscode';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from '../services/ChatSessions';
import { requestObject } from '../services/chatRequest';
import { evidenceOwner } from '../services/PageChannel';
import { globalPath } from '../services/basicSettingsPaths';
import { changeSdk, SdkError, sdkNpm, sdkProfile, type SdkPreview } from '../services/ManagedSdk';
import { builtinSdkCatalog, querySdkVersions, sdkPackage } from '../services/ManagedSdkVersions';
import { sdkConfirmationTimeoutMs, type SdkCatalog } from '../managedSdkProtocol';

const offline = () => process.env.CCGUI_OFFLINE === '1' || !!process.env.CCGUI_OFFLINE_PREVIEW;
interface Request {
  id: string;
  controller: AbortController;
  preview?: SdkPreview;
}

function requireLocalWorkspace() {
  if (!vscode.workspace.isTrusted || vscode.env.remoteName) throw new SdkError('untrusted');
}

function dirty(target: string) {
  return vscode.workspace.textDocuments.some(doc => {
    if (!doc.isDirty || doc.uri.scheme !== 'file') return false;
    const name = doc.uri.fsPath;
    const part = relative(target, existsSync(name) ? realpathSync(name) : name);
    return !isAbsolute(part) && part !== '..' && !part.startsWith('..' + sep);
  });
}

function detectTools(workspace: string) {
  const folders = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file');
  const roots = new Set([workspace, ...folders.map(folder => folder.uri.fsPath)].filter(Boolean));
  try {
    const workspaces = [...roots].map(root => realpathSync(root));
    return sdkNpm({ configured: globalPath('nodePath').trim(), workspaces });
  } catch {
    // Do not use a candidate if we cannot exclude all workspace roots.
    throw new SdkError('tool');
  }
}

async function consent(current: string | null, next: string | null, signal: AbortSignal, node?: string) {
  const zh = vscode.env.language.startsWith('zh');
  const yes = zh ? '确认' : 'Confirm';
  const absent = zh ? '未安装' : 'Not installed';
  const prompt = 'Claude Agent SDK · ' + (current || absent) + ' → ' + (next || absent);
  const detail = [
    '~/.codemoss/dependencies/claude-sdk',
    next ? 'https://registry.npmjs.org/ · ' + sdkPackage + '@' + next : '',
    node ? 'Node.js · ' + node : '',
    current ? (zh ? '操作成功后会保留旧版备份。' : 'A successful change keeps a backup of the previous SDK.') : '',
    zh ? '请先结束其他窗口的任务。' : 'End tasks in other windows first.',
  ].filter(Boolean).join('\n');
  let stop: () => void = () => {};
  const cancel = new Promise<undefined>(resolve => { stop = () => resolve(undefined); });
  const expire = setTimeout(stop, sdkConfirmationTimeoutMs);
  signal.addEventListener('abort', stop, { once: true });
  try {
    if (await Promise.race([cancel, vscode.window.showWarningMessage(prompt, { modal: true, detail }, yes)]) !== yes) {
      throw new SdkError('cancelled');
    }
  } finally {
    clearTimeout(expire);
    signal.removeEventListener('abort', stop);
  }
}

function requestedVersion(data: Record<string, unknown>) {
  const fields = Object.keys(data).length;
  if (fields === 3 && data.action === 'remove') return null;
  if (fields === 4 && data.action === 'install' && typeof data.version === 'string') return data.version;
  throw new SdkError('invalid');
}

export class ManagedSdkHandler {
  private readonly pages = new WeakMap<vscode.Webview, Request>();
  private active?: Request;

  constructor(_context: vscode.ExtensionContext, private readonly busy: () => boolean,
    private readonly tool = detectTools, private readonly registry?: typeof fetch) {}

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
      requireLocalWorkspace();
      let backup: string | undefined;
      let catalog: SdkCatalog = builtinSdkCatalog;
      if (data.action !== 'read') {
        if (!previous || data.revision !== previous.revision) throw new SdkError('changed');
        if (data.action === 'versions' && Object.keys(data).length === 3) {
          if (!offline()) catalog = await querySdkVersions(request.controller.signal, this.registry);
        } else {
          const next = requestedVersion(data);
          backup = await this.mutate(previous, next, request, current, binding.workspace);
          catalog = previous.catalog;
        }
      }
      if (!current()) return false;
      requireLocalWorkspace();
      if (offline()) catalog = builtinSdkCatalog;
      const profile = data.action === 'versions' && previous ? previous.profile : sdkProfile();
      const revision = randomUUID();
      request.preview = { profile, revision, catalog };
      await reply('success', {
        version: profile.version, ...catalog, revision, backup, offline: offline(), busy: this.busy(),
      });
      return true;
    } catch (error) {
      if (current()) await reply(error instanceof SdkError ? error.message : 'failed');
      return false;
    } finally {
      if (this.active === request) this.active = undefined;
    }
  }

  private async mutate(preview: SdkPreview, version: string | null, request: Request, current: () => boolean, workspace: string) {
    const { profile } = preview;
    const { signal } = request.controller;
    const authorize = () => {
      if (!current() || signal.aborted) throw new SdkError('cancelled');
      requireLocalWorkspace();
      if (offline()) throw new SdkError('offline');
      if (this.busy() || this.active && this.active !== request) throw new SdkError('busy');
      if (dirty(profile.target)) throw new SdkError('changed');
    };
    authorize();
    this.active = request;
    return changeSdk(preview, version, authorize, signal, () => this.tool(workspace),
      node => consent(profile.version, version, signal, node));
  }
}
