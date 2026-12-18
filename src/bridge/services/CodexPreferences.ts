import { createHash } from 'crypto';
import * as vscode from 'vscode';
import { validCliModel } from '../../cli/cliTools';
import { defaultCodexAccess } from '../codexAccess';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from './ChatSessions';
import { trustedClaudeDirectory } from './ClaudeRuntime';
import { evidenceOwner } from './PageChannel';
import type { SettingsStore } from './SettingsStore';

type Field = 'model' | 'effort' | 'access';
export const validCodexEffort = (value: unknown): value is string =>
  typeof value === 'string' && ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].includes(value);

// workspaceState can cover several roots. A changed root must not inherit another root's choices.
function scope(binding: ChatBinding) {
  if (binding.provider !== 'codex') return;
  const trusted = vscode.workspace.isTrusted;
  const root = trustedClaudeDirectory(binding.workspace, binding.workspace, trusted);
  if (!root || (binding.cwd !== binding.workspace && !trustedClaudeDirectory(root, binding.cwd, trusted))) return;
  return 'ccg.codex.' + createHash('sha256').update(root).digest('hex') + '.';
}

/** Each binding takes a private copy on entry. Only explicit choices change future defaults. */
export class CodexPreferences {
  private readonly writes = new Map<string, Promise<boolean>>();
  private readonly previous = new Map<string, unknown>();
  private readonly latestAccess = new Map<string, number>();
  private sequence = 0;

  constructor(private readonly store?: vscode.Memento,
    private readonly legacy?: Pick<SettingsStore, 'getCodexSandboxMode'>) {}

  // Memento may expose a tentative value through get() before update() settles.
  private read(key: string) {
    return this.previous.has(key) ? this.previous.get(key) : this.store?.get<unknown>(key);
  }

  restore(binding: ChatBinding) {
    const prefix = scope(binding);
    if (this.store) {
      const model = prefix && this.read(prefix + 'model');
      const effort = prefix && this.read(prefix + 'effort');
      // An explicit model from a history row belongs only to the reopened conversation.
      if (!binding.sessionId || !validCliModel(binding.model)) binding.model = validCliModel(model) ? model : '';
      binding.effort = validCodexEffort(effort) ? effort : '';
    }
    if (!prefix) return;
    const access = this.read(prefix + 'access');
    // Only inherit a restriction. Reading a workspace must not write either store.
    if (access === undefined && this.legacy?.getCodexSandboxMode() === 'workspace-write') {
      return { access: { ...defaultCodexAccess, sandboxSelection: 'workspace-write', sandboxSource: 'migrated' } };
    }
    return { access };
  }

  async select(binding: ChatBinding, message: BridgeMessage, field: 'model' | 'effort') {
    const { content, confirmed, webview } = message;
    if (webview !== binding.page.view || !(field === 'model' ? validCliModel(content) : validCodexEffort(content))) return false;
    // Legacy history replay has no request id and must not change workspace preferences.
    if (confirmed && !await this.save(binding, field, content)) return false;
    if (webview !== binding.page.view) return false;
    binding[field] = content;
    return true;
  }

  // Reserve before the native call. A late acknowledgement from another tab
  // may update that tab, but cannot supersede a more recent permission choice.
  beginAccess(binding: ChatBinding) {
    const order = ++this.sequence;
    return (selection: object) => this.save(binding, 'access', selection, order);
  }

  private async save(binding: ChatBinding, field: Field, value: string | object, order?: number) {
    const store = this.store;
    if (!store) return true;
    const prefix = scope(binding);
    const owner = evidenceOwner(binding.page.view);
    if (!prefix || !owner) return false;
    const key = prefix + field;
    const write = async () => {
      if (owner !== evidenceOwner(binding.page.view) || prefix !== scope(binding)) return false;
      if (order !== undefined && order < (this.latestAccess.get(key) ?? 0)) return true;
      this.previous.set(key, this.read(key));
      await store.update(key, value);
      this.previous.delete(key);
      if (order !== undefined) this.latestAccess.set(key, order);
      return owner === evidenceOwner(binding.page.view);
    };
    const pending = (this.writes.get(key) ?? Promise.resolve(true)).then(write).catch(() => false);
    this.writes.set(key, pending);
    try { return await pending; }
    finally { if (this.writes.get(key) === pending) this.writes.delete(key); }
  }
}
