import * as vscode from 'vscode';
import { existsSync, realpathSync } from 'fs';
import { requestObject } from '../services/chatRequest';
import { trustedClaudeDirectory } from '../services/ClaudeRuntime';
import { codexConfigDirectory } from '../services/CodexSettingsStore';
import { claudeConfigDirectory } from '../services/claudeConfigDirectory';
import { evidenceOwner } from '../services/PageChannel';
import type { ChatBinding } from '../services/ChatSessions';
import { check, issue, type Fields } from '../services/hooks/declarations';
import { HookStore } from '../services/hooks/HookStore';
import { HookFiles, sources, type Backup } from '../services/hooks/storage';
import type { BridgeMessage } from '../types';
import { callWindowArgs } from './helpers';

const operations = new Set(['get_hooks', 'get_hook_source', 'save_hook_source',
  'restore_hook_source', 'toggle_hook', 'cancel_hook_operation']);
type Page = {
  pending?: { requestId: string; controller: AbortController };
  editor?: { location: string; revision: string };
  backup?: Backup;
};

function store(binding: ChatBinding, storage: string) {
  check(trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted), 'INVALID_HOOK_PATH');
  const roots = (vscode.workspace.workspaceFolders ?? []).filter(folder => folder.uri.scheme === 'file')
    .map(folder => realpathSync(folder.uri.fsPath));
  const project = realpathSync(binding.workspace);
  check(roots.includes(project), 'INVALID_HOOK_PATH');
  const dirty = (target: string) => vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === 'file'
    && (doc.uri.fsPath === target || (existsSync(doc.uri.fsPath) && realpathSync(doc.uri.fsPath) === target)));
  return new HookStore(new HookFiles(sources(project, claudeConfigDirectory(), codexConfigDirectory()), storage, roots, dirty));
}

async function confirm(target: string, signal: AbortSignal) {
  const zh = vscode.env?.language?.startsWith('zh');
  const yes = zh ? '写入' : 'Save';
  const title = zh ? '确认修改 Hooks 配置？' : 'Save the Hook configuration?';
  const hint = zh ? '共享配置可能影响其他协作者。启用不会授予工作区信任。'
    : 'Shared files can affect collaborators. Enabling does not grant workspace trust.';
  let cancel: () => void = () => {};
  const cancelled = new Promise<undefined>(resolve => { cancel = () => resolve(undefined); });
  signal.addEventListener('abort', cancel);
  const timeout = setTimeout(cancel, 24000);
  try {
    return await Promise.race([vscode.window.showWarningMessage(title, {
      modal: true, detail: target + '\n' + hint,
    }, yes), cancelled]) === yes;
  } finally {
    signal.removeEventListener('abort', cancel);
    clearTimeout(timeout);
  }
}

export class HooksHandler {
  private readonly pages = new WeakMap<vscode.Webview, Page>();
  constructor(private readonly context: vscode.ExtensionContext) {}

  handle(message: BridgeMessage, binding: ChatBinding): Promise<boolean> | undefined {
    if (operations.has(message.event)) return this.receive(message, binding);
  }

  release(view: vscode.Webview) {
    this.pages.get(view)?.pending?.controller.abort();
    this.pages.delete(view);
  }

  private async receive(message: BridgeMessage, binding: ChatBinding) {
    const { webview, event } = message;
    const data = requestObject(message.content);
    const requestId = data?.requestId;
    if (!data || typeof requestId !== 'string' || !/^[\w:-]{1,128}$/.test(requestId)) return false;
    const page: Page = this.pages.get(webview) ?? {};
    this.pages.set(webview, page);
    if (event === 'cancel_hook_operation') {
      if (page.pending?.requestId === requestId) page.pending.controller.abort();
      return true;
    }
    let response;
    try {
      check(binding.page.view === webview && evidenceOwner(webview));
      const files = store(binding, this.context.globalStorageUri.fsPath);
      if (event === 'get_hooks') {
        response = files.catalog();
      } else if (event === 'get_hook_source') {
        page.pending?.controller.abort();
        page.editor = page.backup = undefined;
        check(typeof data.location === 'string');
        response = files.open(data.location);
        page.editor = { location: data.location, revision: response.revision };
      } else {
        response = await this.write(message, binding, data, requestId, page, files);
      }
    } catch (error) {
      const errorCode = issue(error, event.startsWith('get_') ? 'READ_FAILED' : 'WRITE_FAILED');
      callWindowArgs(webview, 'onHookResult', [{ event, requestId, success: false, errorCode }]);
      return false;
    }
    callWindowArgs(webview, 'onHookResult', [{ ...response, event, requestId, success: true }]);
    return true;
  }

  private async write(message: BridgeMessage, binding: ChatBinding, data: Fields,
    requestId: string, page: Page, files: HookStore) {
    const { event, webview } = message;
    check(!page.pending, 'HOOK_FILE_LOCKED');
    if (event !== 'toggle_hook') {
      check(page.editor && page.editor.location === data.location && page.editor.revision === data.expectedRevision,
        'HOOK_REVISION_CONFLICT');
    }
    const { target } = files.plan(event, data, page.backup);
    const until = Date.now() + 24000;
    const controller = new AbortController();
    page.pending = { requestId, controller };
    try {
      check(await confirm(target, controller.signal), 'HOOK_SHARED_CONFIRMATION_REQUIRED');
      check(Date.now() < until && !controller.signal.aborted && evidenceOwner(webview)
        && binding.page.view === webview, 'HOOK_REVISION_CONFLICT');
      // Resolve trusted paths again after the modal. Recheck the file, disabled
      // state, native preferences, dirty buffers and the original editor grant.
      const next = store(binding, this.context.globalStorageUri.fsPath).plan(event, data, page.backup);
      check(next.target === target, 'HOOK_REVISION_CONFLICT');
      const change = next.commit();
      if ('backup' in change && page.editor && 'revision' in change.result) {
        page.backup = change.backup;
        page.editor.revision = change.result.revision;
      }
      return change.result;
    } finally {
      page.pending = undefined;
    }
  }
}
