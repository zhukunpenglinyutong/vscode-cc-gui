import { randomUUID } from 'crypto';
import { realpathSync } from 'fs';
import * as vscode from 'vscode';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from '../services/ChatSessions';
import { trustedClaudeDirectory } from '../services/ClaudeRuntime';
import { evidenceOwner } from '../services/PageChannel';
import { requestObject } from '../services/chatRequest';
import { savedProviderSection } from '../services/ProviderStore';
import { CatalogError, ensure, revision, sourceOf, within, type Source, type Input } from '../services/ecosystem/catalog';
import { library } from '../services/ecosystem/library';
import { mcp } from '../services/ecosystem/mcp';
import { skills } from '../services/ecosystem/skills';
import { builtInMarketplaceEntries, MCP_MARKETPLACE_SOURCES } from '../services/mcpMarketplaceClient';

function load(source: Source) {
  if (source.tab === 'agents' || source.tab === 'prompts') return library(source);
  if (source.engine === 'codex') ensure(savedProviderSection('codex').section.localConfigAuthorized === true, 'unauthorized');
  return source.tab === 'mcp' ? mcp(source) : skills(source);
}

function marketplace() {
  return builtInMarketplaceEntries(MCP_MARKETPLACE_SOURCES[0]).map(entry => {
    // Python reference servers use uvx. Never substitute an identically named npm package.
    const { command, args } = ['fetch', 'time'].includes(entry.name)
      ? { command: 'uvx', args: ['mcp-server-' + entry.name] } : entry.installOptions[0];
    return { id: entry.id, name: entry.name, body: JSON.stringify({ command, args }, null, 2) };
  });
}

interface Session {
  owner: object;
  grants?: Map<string, string>;
  active?: string;
  cancel?: () => void;
}

// One refresh authorizes at most the two visible scopes. The revision includes
// the workspace, engine, tab and scope, even when both read the same file.
function readCatalogs(state: Session, source: Source, combined: boolean) {
  const grants = new Map<string, string>();
  const read = (target: Source) => {
    try {
      const catalog = load(target);
      const version = randomUUID();
      grants.set(version, revision(target, catalog));
      return { version, rows: catalog.rows };
    } catch (error) {
      if (!combined) throw error;
      return { error: error instanceof CatalogError ? error.message : 'failed' };
    }
  };
  const global = read(combined ? { ...source, project: false } : source);
  const project = combined ? read({ ...source, project: true }) : undefined;
  state.grants = grants;
  if (!grants.size) throw new CatalogError(global.error ?? 'failed');
  return { ...global, project };
}

function workspace(binding: ChatBinding) {
  ensure(trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted), 'untrusted');
  const root = realpathSync(binding.workspace);
  ensure(vscode.workspace.workspaceFolders?.some(folder =>
    folder.uri.scheme === 'file' && realpathSync(folder.uri.fsPath) === root), 'untrusted');
  return root;
}

function writable(target: string, source: Source, global = false) {
  if (source.project && source.tab !== 'mcp' && !global) {
    ensure(within(source.workspace, target), 'unsafe');
  } else {
    ensure(!vscode.workspace.workspaceFolders?.some(folder =>
      folder.uri.scheme === 'file' && within(realpathSync(folder.uri.fsPath), target)), 'unsafe');
  }
  ensure(!vscode.workspace.textDocuments.some(doc => {
    if (!doc.isDirty || doc.uri.scheme !== 'file') return false;
    if (doc.uri.fsPath === target) return true;
    try { return realpathSync(doc.uri.fsPath) === target; }
    catch { return false; } // Unrelated unsaved new files have no physical identity.
  }), 'dirty');
}

async function confirmation(state: Session, source: Source, action: unknown, target: string, detail: string) {
  const zh = vscode.env?.language.startsWith('zh');
  const accept = zh ? '确认修改' : 'Apply';
  const title = zh ? '修改本地配置？MCP 和技能可能在后续会话运行命令。' :
    'Change local configuration? MCP servers and skills may run commands in future sessions.';
  const body = [source.engine, source.tab, source.project ? 'project' : 'global', action].join(' · ') +
    '\n' + target + '\n' + detail;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<undefined>(resolve => {
    state.cancel = () => resolve(undefined);
    timer = setTimeout(state.cancel, 24000);
  });
  try {
    const answer = await Promise.race([expired, vscode.window.showWarningMessage(title, { modal: true, detail: body }, accept)]);
    ensure(answer === accept, 'cancelled');
  } finally {
    if (timer) clearTimeout(timer);
    state.cancel = undefined;
  }
}

export class EcosystemSettingsHandler {
  private readonly sessions = new WeakMap<vscode.Webview, Session>();
  constructor(_context: vscode.ExtensionContext) { }

  release(view: vscode.Webview) {
    this.sessions.get(view)?.cancel?.();
    this.sessions.delete(view);
  }

  handle(message: BridgeMessage, binding: ChatBinding) {
    if (message.event === 'ecosystem_settings') return this.run(message, binding);
  }

  private async run({ webview: view, content }: BridgeMessage, binding: ChatBinding) {
    const data = requestObject(content);
    const requestId = data?.requestId;
    const owner = evidenceOwner(view);
    if (!owner || binding.page.view !== view || !data || typeof requestId !== 'string' ||
      !/^[\w-]{1,128}$/.test(requestId)) return false;
    let state = this.sessions.get(view);
    if (!state || state.owner !== owner) {
      this.release(view);
      state = { owner };
      this.sessions.set(view, state);
    }
    if (data.action === 'cancel') {
      if (state.active === data.target) this.release(view);
      return true;
    }
    const current = () => this.sessions.get(view) === state && evidenceOwner(view) === owner && binding.page.view === view;
    const reply = (result: Input) => {
      if (current()) return view.postMessage({ type: 'ecosystem_settings_result', requestId, ...result });
    };
    if (state.active) {
      await reply({ success: false, error: 'busy' });
      return false;
    }
    state.active = requestId;
    try {
      const source = sourceOf(data, workspace(binding));
      const combined = data.includeProject === true;
      if (combined) ensure(source.tab === 'skills' || (source.tab === 'mcp' && source.engine === 'claude'));
      if (data.action === 'market') {
        ensure(source.tab === 'mcp');
        await reply({ success: true, market: marketplace() });
        return true;
      }
      if (data.action !== 'list') {
        await this.write(state, source, data, () => current() && workspace(binding) === source.workspace);
        ensure(current(), 'cancelled');
      }
      const catalogs = readCatalogs(state, source, combined);
      const online = process.env.CCGUI_OFFLINE !== '1' && !process.env.CCGUI_OFFLINE_PREVIEW;
      await reply({ success: true, ...catalogs, online });
      return true;
    } catch (error) {
      await reply({ success: false, error: error instanceof CatalogError ? error.message : 'failed' });
      return false;
    } finally {
      state.active = undefined;
    }
  }

  private async write(state: Session, source: Source, data: Input, current: () => boolean) {
    const hash = typeof data.version === 'string' && state.grants?.get(data.version);
    ensure(hash, 'conflict');
    const plan = () => {
      const catalog = load(source);
      ensure(hash === revision(source, catalog), 'conflict');
      const mutation = catalog.change(data);
      writable(mutation.target, source, mutation.global);
      if (mutation.destination) writable(mutation.destination, source);
      return mutation;
    };
    const initial = plan();
    await confirmation(state, source, data.action, initial.target, initial.detail);
    ensure(current(), 'cancelled');
    const latest = plan();
    ensure(initial.target === latest.target && initial.detail === latest.detail, 'conflict');
    state.grants = undefined;
    await latest.commit();
  }
}
