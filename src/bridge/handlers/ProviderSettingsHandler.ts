import * as vscode from 'vscode';
import { randomUUID } from 'crypto';
import { existsSync, realpathSync } from 'fs';
import { join } from 'path';
import { nativeSupplierRevision } from '../../../ai-bridge/config/supplier-revision.js';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from '../services/ChatSessions';
import { requestObject } from '../services/chatRequest';
import { evidenceOwner } from '../services/PageChannel';
import { type ProviderStore, savedProviderSection } from '../services/ProviderStore';
import { EditorError, editorRows, providerPlan } from '../services/providerEditor';
import type { ProviderKind, Provider } from '../services/providerChanges';
import { claudeConfigDirectory } from '../services/claudeConfigDirectory';
import { codexConfigDirectory } from '../services/CodexSettingsStore';

function profile(engine: ProviderKind) {
  const source = savedProviderSection(engine);
  const directory = engine === 'claude' ? claudeConfigDirectory() : codexConfigDirectory();
  const files = engine === 'claude' ? ['settings.json'] : ['auth.json', 'config.toml'];
  const stamp = nativeSupplierRevision(engine, source.before.version ?? '', directory);
  return { source, directory, stamp, paths: [source.before.path, ...files.map(name => join(directory, name))] };
}

function clean(paths: string[]) {
  const real = (path: string) => existsSync(path) ? realpathSync(path) : path;
  return !vscode.workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === 'file' &&
    paths.some(path => real(path) === real(doc.uri.fsPath)));
}

interface Page {
  id: string;
  engine: ProviderKind;
  revision?: string;
  stamp?: string;
  abort: AbortController;
}

function operation(action: unknown, zh: boolean) {
  switch (action) {
    case 'add': return zh ? '新增供应商' : 'Add provider';
    case 'update': return zh ? '更新供应商' : 'Update provider';
    case 'switch': return zh ? '启用全局供应商' : 'Activate global provider';
    case 'delete': return zh ? '删除供应商' : 'Delete provider';
    case 'revoke': return zh ? '撤销本机授权' : 'Revoke local authorization';
    default: return zh ? '调整供应商顺序' : 'Reorder providers';
  }
}

export class ProviderSettingsHandler {
  private readonly pages = new WeakMap<vscode.Webview, Page>();
  constructor(_context: vscode.ExtensionContext, private readonly store: ProviderStore,
    private readonly onSwitch?: (engine: ProviderKind, id: string, source: vscode.Webview) => void) {}

  handle(message: BridgeMessage, binding: ChatBinding) {
    if (message.event !== 'provider_settings') return;
    const data = requestObject(message.content);
    if (!data || typeof data.requestId !== 'string' || !/^[\w-]{1,128}$/.test(data.requestId)
      || (data.engine !== 'claude' && data.engine !== 'codex')) return Promise.resolve(false);
    return this.dispatch(message.webview, binding, data, data.engine, data.requestId);
  }

  release(view: vscode.Webview) {
    this.pages.get(view)?.abort.abort();
    this.pages.delete(view);
  }

  private async dispatch(view: vscode.Webview, binding: ChatBinding, data: Provider, engine: ProviderKind, id: string) {
    const old = this.pages.get(view);
    const respond = (status: string, extra = {}) => view.postMessage({
      type: 'provider_settings_result', requestId: id, engine, status, ...extra,
    });
    if (data.action === 'cancel') {
      if (old?.id === data.target && engine === old?.engine) this.release(view);
      return true;
    }
    if (view !== binding.page.view || !evidenceOwner(view) || !vscode.workspace.isTrusted) {
      await respond('untrusted');
      return false;
    }
    if (data.action !== 'read' && (!old?.revision || old.revision !== data.revision || old.engine !== engine)) {
      await respond('changed');
      return false;
    }
    this.release(view);
    const page: Page = { id, engine, abort: new AbortController() };
    this.pages.set(view, page);
    try {
      if (data.action !== 'read') await this.write(view, binding, page, data, old?.stamp);
      if (this.pages.get(view) !== page) return false;
      const current = profile(engine);
      const rows = editorRows(engine, current.source.section);
      page.revision = randomUUID();
      page.stamp = current.stamp;
      await respond('success', { revision: page.revision, rows });
      return true;
    } catch (error) {
      if (this.pages.get(view) !== page) return false;
      this.release(view);
      const conflict = error instanceof Error && 'code' in error && error.code === 'PROVIDER_CONFLICT';
      const status = error instanceof EditorError ? error.message : conflict ? engine + 'Conflict' : 'failed';
      // These operations stopped before writing. A later request still rechecks the disk stamp.
      if (old?.revision && data.action !== 'read' && (conflict || ['invalid', 'active', 'cancelled'].includes(status))) {
        this.pages.set(view, old);
        await respond(status, { revision: old.revision });
      } else await respond(status);
      return false;
    }
  }

  private async write(view: vscode.Webview, binding: ChatBinding, page: Page, data: Provider, stamp?: string) {
    const { engine, abort } = page;
    const check = () => {
      if (binding.page.view !== view || !evidenceOwner(view) || this.pages.get(view) !== page ||
        !vscode.workspace.isTrusted || abort.signal.aborted) throw new EditorError('cancelled');
      const current = profile(engine);
      if (current.stamp !== stamp || !clean(current.paths)) throw new EditorError('changed');
      return current;
    };
    const plan = providerPlan(engine, check().source.section, data);
    const zh = vscode.env.language.startsWith('zh');
    const save = zh ? '确认' : 'Confirm';
    const title = operation(data.action, zh) + ' · ' + engine;
    const note = zh ? '此操作修改全局配置，可能影响其他会话或外部 CLI。' :
      'Global changes may affect other sessions or external CLI tools.';
    const stop = new Promise<undefined>(resolve => abort.signal.addEventListener('abort', () => resolve(undefined), { once:true }));
    const timer = setTimeout(() => abort.abort(), 90000);
    try {
      const consent = await Promise.race([stop, vscode.window.showWarningMessage(title, {
        modal: true, detail: plan.target + '\n' + note,
      }, save)]);
      if (consent !== save) throw new EditorError('cancelled');
      let key: string | undefined;
      if (plan.needsKey) {
        check();
        key = await Promise.race([stop, vscode.window.showInputBox({
          title: zh ? '输入此地址的新 API 密钥' : 'Enter a new API key for this endpoint',
          prompt: plan.target, password:true, ignoreFocusOut:true,
        })]);
        if (key === undefined) throw new EditorError('cancelled');
      }
      const { source, directory } = check();
      const previous = source.section.current;
      this.store.applySaved(engine, plan.change(key), source, directory);
      if (source.section.current !== previous) this.onSwitch?.(engine, source.section.current, view);
    } finally {
      clearTimeout(timer);
    }
  }
}
