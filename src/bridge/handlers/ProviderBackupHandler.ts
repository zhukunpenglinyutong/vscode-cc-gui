import { randomUUID } from 'crypto';
import { homedir } from 'os';
import { basename, join } from 'path';
import * as vscode from 'vscode';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from '../services/ChatSessions';
import type { ProviderStore } from '../services/ProviderStore';
import type { ProviderKind } from '../services/providerChanges';
import { requestObject } from '../services/chatRequest';
import { evidenceOwner } from '../services/PageChannel';
import { BackupError, decodeBackup, encodeBackup } from '../services/providerBackupCodec';
import { readBackup, saveBackup, verifyConfig } from '../services/providerBackupFiles';

const events = new Set(['provider_backup', 'open_file_chooser_for_codex_cc_switch',
  'preview_codex_cc_switch_import', 'save_imported_codex_providers']);
const limit = 180_000;
type Check = () => void;
type Preview = ReturnType<ProviderStore['previewBackup']>;
interface Selection {
  token: string;
  file: string;
  engine: ProviderKind;
  database: boolean;
  digest: string;
  version: string;
  plan: Preview;
}
interface Job {
  id: string;
  expiry: NodeJS.Timeout;
  deadline: number;
  selection?: Selection;
}

function matches(job: Job | undefined, engine: ProviderKind, event: string, token: unknown) {
  return job?.selection && job.deadline > Date.now() && job.selection.token === token
    && job.selection.engine === engine && job.selection.database === (event === 'save_imported_codex_providers');
}

async function askPassword(title: string, check: Check) {
  const value = await vscode.window.showInputBox({ title, password: true, ignoreFocusOut: true });
  check();
  if (value === undefined) throw new BackupError('cancelled');
  return value;
}

async function exportPassword(check: Check) {
  const zh = vscode.env.language.startsWith('zh');
  const password = await askPassword(zh ? '备份密码（至少 8 位，留空为明文）'
    : 'Backup password (8 or more characters, blank for plain text)', check);
  if (password) {
    if (password.length < 8) throw new BackupError('passwordShort');
    const confirm = await askPassword(zh ? '再次输入密码' : 'Repeat password', check);
    if (password !== confirm) throw new BackupError('passwordMismatch');
  } else {
    const action = zh ? '明文导出' : 'Export plain text';
    const choice = await vscode.window.showWarningMessage(zh ? '文件将包含明文 API 密钥，请妥善保管。'
      : 'The file will contain unencrypted API keys. Keep it private.', { modal: true }, action);
    check();
    if (choice !== action) throw new BackupError('cancelled');
  }
  return password;
}

function localFile(uri: vscode.Uri | undefined) {
  if (!uri) throw new BackupError('cancelled');
  if (uri.scheme !== 'file') throw new BackupError();
  return uri.fsPath;
}

async function selectFile(database: boolean, check: Check) {
  const selected = await vscode.window.showOpenDialog({
    canSelectMany: false, canSelectFolders: false, canSelectFiles: true,
    filters: database ? { 'cc-switch': ['db'] } : { CCGUI: ['json'] },
    defaultUri: database ? vscode.Uri.file(join(homedir(), '.cc-switch', 'cc-switch.db')) : undefined,
  });
  check();
  return localFile(selected?.[0]);
}

export class ProviderBackupHandler {
  private readonly jobs = new WeakMap<vscode.Webview, Job>();
  constructor(private readonly store: ProviderStore) {}

  handle(message: BridgeMessage, binding: ChatBinding): Promise<boolean> | undefined {
    if (!events.has(message.event)) return;
    const data = requestObject(message.content);
    if (!data || typeof data.requestId !== 'string' || !/^[\w-]{1,128}$/.test(data.requestId)
      || (data.engine !== 'claude' && data.engine !== 'codex')) return Promise.resolve(false);
    return this.dispatch(message, binding, data.engine, data.requestId, data);
  }

  release(view: vscode.Webview, job = this.jobs.get(view)) {
    if (!job) return;
    clearTimeout(job.expiry);
    if (this.jobs.get(view) === job) this.jobs.delete(view);
  }

  private async dispatch(message: BridgeMessage, binding: ChatBinding, engine: ProviderKind,
    requestId: string, data: Record<string, unknown>) {
    const { webview: view, event } = message;
    const previous = this.jobs.get(view);
    const respond = (status: string, fields?: object) => view.postMessage({
      type: 'provider_backup_result', requestId, engine, status, ...fields,
    });
    if (event === 'provider_backup' && data.action === 'cancel') {
      if (previous && previous.id === data.target) this.release(view, previous);
      return true;
    }
    if (!vscode.workspace.isTrusted) {
      await respond('untrusted');
      return false;
    }
    if (previous && !previous.selection) {
      await respond('busy');
      return false;
    }
    const importing = event === 'save_imported_codex_providers' || (event === 'provider_backup' && data.action === 'import');
    if (importing && !matches(previous, engine, event, data.selection)) {
      await respond('changed');
      return false;
    }
    if (previous) this.release(view, previous);
    const deadline = Date.now() + limit;
    const job: Job = { id: requestId, deadline, expiry: setTimeout(() => this.release(view, job), limit) };
    job.expiry.unref();
    this.jobs.set(view, job);
    const check = () => {
      if (this.jobs.get(view) !== job || binding.page.view !== view || !evidenceOwner(view)
        || !vscode.workspace.isTrusted || Date.now() >= deadline) throw new BackupError('cancelled');
    };
    try {
      check();
      const result = importing && previous?.selection
        ? await this.confirm(previous.selection, data.indices, check)
        : await this.run(event, data, engine, job, check);
      if (!await respond('success', result)) this.release(view, job);
      return true;
    } catch (error) {
      this.release(view, job);
      await respond(error instanceof BackupError ? error.message : 'failed');
      return false;
    } finally {
      if (!job.selection) this.release(view, job);
    }
  }

  private async run(event: string, data: Record<string, unknown>, engine: ProviderKind, job: Job, check: Check) {
    const database = event !== 'provider_backup';
    if (database && engine !== 'codex') throw new BackupError();
    if (!database && data.action === 'export') return this.export(engine, check);
    if (!database && data.action !== 'select') throw new BackupError();
    const path = event === 'preview_codex_cc_switch_import' ? join(homedir(), '.cc-switch', 'cc-switch.db')
      : await selectFile(database, check);
    const { file, digest, bytes, version } = readBackup(path, database);
    const password = () => askPassword(vscode.env.language.startsWith('zh') ? '输入文件密码' : 'Backup password', check);
    try {
      const plan = database ? await this.store.previewDatabase(bytes)
        : this.store.previewBackup(engine, (await decodeBackup(engine, bytes, password)).providers);
      check();
      const token = randomUUID();
      job.selection = { token, engine, database, file, digest, version, plan };
      return { selection: token, fileName: basename(file), rows: plan.rows };
    } finally {
      bytes.fill(0);
    }
  }

  private async confirm(selected: Selection, indices: unknown, check: Check) {
    const { engine, file, digest, database, plan } = selected;
    const zh = vscode.env.language.startsWith('zh');
    const action = zh ? '导入' : 'Import';
    const choice = await vscode.window.showWarningMessage(zh
      ? '仅导入可信供应商。使用时可能向其发送数据或执行配置中的命令。'
      : 'Import only trusted providers. Using them may send data to their endpoints or run configured commands.',
    { modal: true, detail: engine + ' · ' + basename(file) }, action);
    check();
    if (choice !== action) throw new BackupError('cancelled');
    const source = readBackup(file, database);
    source.bytes.fill(0);
    if (digest !== source.digest || selected.version !== source.version
      || vscode.workspace.textDocuments.some(doc => doc.isDirty
        && (doc.uri.fsPath === plan.before.path || doc.uri.fsPath === file))) throw new BackupError('changed');
    verifyConfig(plan.before);
    check();
    const imported = plan.commit(indices);
    return { imported, skipped: plan.rows.length - imported };
  }

  private async export(engine: ProviderKind, check: Check) {
    const { payload, skipped, before } = this.store.exportBackup(engine);
    const password = await exportPassword(check);
    const uri = await vscode.window.showSaveDialog({ filters: { CCGUI: ['json'] },
      defaultUri: vscode.Uri.file(join(homedir(), 'ccgui-' + engine + '-providers.json')) });
    check();
    const file = localFile(uri);
    const text = await encodeBackup(engine, payload, password);
    check();
    saveBackup(file, text, before);
    return { exported: payload.providers.length, skipped: skipped.length, skippedProviders: skipped.slice(0, 20) };
  }
}
