import { randomUUID } from 'crypto';
import { realpathSync } from 'fs';
import * as vscode from 'vscode';
import type { BridgeMessage } from '../types';
import { requestObject } from '../services/chatRequest';
import { trustedClaudeDirectory, inWorkspace } from '../services/ClaudeRuntime';
import type { ChatBinding } from '../services/ChatSessions';
import type { SettingsStore } from '../services/SettingsStore';
import { evidenceOwner } from '../services/PageChannel';
import { featureSettings, saveFeature, permissionSettings, prepareRules, type Section } from '../services/advancedSettings';

function occupied(file: string) {
  return vscode.workspace.workspaceFolders?.some(f => f.uri.scheme === 'file' && inWorkspace(realpathSync(f.uri.fsPath),file))
    || vscode.workspace.textDocuments.some(d => {
      if (!d.isDirty || d.uri.scheme !== 'file') return false;
      if (d.uri.fsPath === file) return true;
      try { return realpathSync(d.uri.fsPath) === file; }
      catch (error) {
        // New files have no physical identity. Other lookup errors cannot prove the target is free.
        return !(error instanceof Error && 'code' in error && error.code === 'ENOENT');
      }
    });
}

async function confirmRules(file: string, key: string, changes: string, signal: AbortSignal) {
  const zh = vscode.env.language.startsWith('zh');
  const yes = zh ? '保存' : 'Save';
  const title = zh ? '修改全局 Claude 权限？' : 'Change global Claude permissions?';
  const hint = zh ? '此更改会影响所有项目，可能允许工具无需再次确认即可执行。'
    : 'This affects every project and may allow tools to run without prompting.';
  let cancel = () => {};
  const stopped = new Promise<undefined>(resolve => { cancel = () => resolve(undefined); });
  signal.addEventListener('abort',cancel);
  const timeout = setTimeout(cancel,24000);
  try {
    return await Promise.race([stopped,vscode.window.showWarningMessage(title,
      {modal:true,detail:file + '\npermissions.' + key + '\n' + changes + '\n' + hint},yes)]) === yes;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort',cancel);
  }
}

type Grant = { tab: Section; revision: string; stamp: string };
type Job = { view: vscode.Webview; requestId: string; controller: AbortController };
export class AdvancedSettingsHandler {
  private readonly grants = new WeakMap<vscode.Webview, Grant>();
  private job?: Job;

  constructor(private readonly context: vscode.ExtensionContext, private readonly store: SettingsStore) {}

  handle(message: BridgeMessage, binding: ChatBinding) {
    if (message.event === 'advanced_settings') return this.request(message,binding);
  }

  release(view: vscode.Webview) {
    if (this.job?.view === view) this.job.controller.abort();
    this.grants.delete(view);
  }

  private read(tab: Section, binding: ChatBinding) {
    if (!trustedClaudeDirectory(binding.workspace,binding.cwd,vscode.workspace.isTrusted)) throw new Error('untrusted');
    if (tab !== 'permissions') return featureSettings(this.context.globalState,this.store,binding.workspace,tab);
    if (binding.provider !== 'claude') throw new Error('unsupported');
    return permissionSettings();
  }

  private async save(job: Job, binding: ChatBinding, grant: Grant, key: string, value: unknown) {
    const {tab,stamp} = grant;
    const valid = () => this.grants.get(job.view) === grant && !job.controller.signal.aborted
      && evidenceOwner(job.view) && binding.page.view === job.view && this.read(tab,binding).stamp === stamp;
    if (!valid()) return 'conflict';
    if (tab !== 'permissions') {
      await saveFeature(this.context.globalState,this.store,binding.workspace,tab,key,value);
      return;
    }
    const before = permissionSettings();
    if (before.stamp !== stamp) return 'conflict';
    if (occupied(before.file)) return 'conflict';
    const {changes,commit} = prepareRules(before,key,value);
    if (!await confirmRules(before.file,key,changes,job.controller.signal)) return 'cancelled';
    if (!valid()) return 'conflict';
    if (occupied(before.file)) return 'conflict';
    commit();
  }

  private async request(message: BridgeMessage,binding: ChatBinding) {
    const {webview:view} = message;
    const {requestId,tab,key,value,revision} = requestObject(message.content) ?? {};
    if (typeof requestId !== 'string' || !/^[\w-]{1,96}$/.test(requestId)) return false;
    if (key === 'cancel') {
      if (this.job?.view === view && this.job.requestId === requestId) this.release(view);
      return true;
    }
    if (!message.confirmed || typeof key !== 'string'
      || (tab !== 'permissions' && tab !== 'commit' && tab !== 'promptEnhancer')) return false;
    const live = () => binding.page.view === view && !!evidenceOwner(view);
    const reply = {type:'advanced_settings_result',requestId,tab,key};
    function fail(reason:string) {
      if (live()) void view.postMessage({...reply,ok:false,reason});
      return false;
    }
    try {
      if (!live()) return false;
      if (key !== 'read') {
        const grant = this.grants.get(view);
        if (!grant || grant.tab !== tab || grant.revision !== revision || this.job) return fail('conflict');
        this.job = { view,requestId,controller:new AbortController() };
        try {
          const reason = await this.save(this.job,binding,grant,key,value);
          if (reason) return fail(reason);
          if (!live() || this.job.controller.signal.aborted) return false;
        } finally { this.job = undefined; }
      }
      const { values,stamp } = this.read(tab,binding);
      const next = randomUUID();
      this.grants.set(view,{tab,revision:next,stamp});
      void view.postMessage({...reply,ok:true,values,revision:next});
      return true;
    } catch { return fail(vscode.workspace.isTrusted ? 'invalid' : 'untrusted'); }
  }
}
