import { createHash, randomUUID } from 'crypto';
import { join } from 'path';
import type { ExtensionContext, Webview } from 'vscode';
import { boundClaudeConfig, claudeConfigDirectory, claudeConfigOverride } from './claudeConfigDirectory';
import { codexConfigDirectory } from './CodexSettingsStore';
import { commitConfig, readSnapshot } from './configTransaction';
import { type ProviderKind, validProviderId } from './providerChanges';
import { claudeTarget } from './ClaudeSteer';
import type { ChatBinding, ChatSessions } from './ChatSessions';
import { checkedRoute, claudeDisplay, supplierCatalog, type SupplierRoute } from './sessionSupplierCatalog';

interface Menu {
  view: Webview;
  session: string;
  explicit: boolean;
  token: string;
  version?: string;
  nativeVersion?: string;
  expires: number;
  bookmark?: string;
  root: string;
}

/** A verified historical session has a private workspace bookmark. Unsaved
 * chats live only on their binding. Neither path activates a global supplier. */
function file(context: ExtensionContext, binding: ChatBinding) {
  if (!binding.sessionId || !context.storageUri) return;
  const root = binding.provider === 'claude' ? claudeConfigDirectory() : codexConfigDirectory();
  const frozen = boundClaudeConfig(binding);
  if (frozen && frozen.directory !== claudeConfigOverride()) throw new Error('supplier_root_changed');
  const key = createHash('sha256').update(JSON.stringify([
    binding.workspace, binding.cwd, root, binding.provider, binding.sessionId,
  ])).digest('hex');
  return join(context.storageUri.fsPath, 'session-suppliers', key + '.json');
}

function bookmark(context: ExtensionContext, binding: ChatBinding) {
  const path = file(context, binding);
  if (!path) return;
  const snapshot = readSnapshot(path);
  if (snapshot.content === undefined) return { snapshot };
  const id: unknown = JSON.parse(snapshot.content);
  if (!validProviderId(id)) throw new Error('invalid_supplier');
  return { snapshot, id };
}

function remember(before: ReturnType<typeof bookmark>, id: string) {
  if (!before || !id || before.id === id) return before?.snapshot.version;
  commitConfig([{ before:before.snapshot, content:JSON.stringify(id) }]);
  return readSnapshot(before.snapshot.path).version;
}

export class SessionSuppliers {
  private readonly menus = new WeakMap<ChatBinding,Menu>();
  constructor(private readonly context: ExtensionContext) {}

  // Called only after history ownership and cwd have been established.
  restore(binding: ChatBinding) {
    if (binding.provider !== 'claude' && binding.provider !== 'codex') return;
    binding.supplierId = undefined;
    binding.claudeThinking = undefined;
    this.menus.delete(binding);
    try {
      binding.supplierId = bookmark(this.context,binding)?.id;
    } catch {
      // Fail closed instead of silently sending through another account.
      binding.supplierId = '__session_supplier_unavailable__';
    }
  }

  claimed(binding: ChatBinding) {
    if (!binding.supplierId) return;
    const before = bookmark(this.context,binding);
    if (!before?.id) remember(before,binding.supplierId);
  }

  // Reading a catalog or probing models can populate supplierId before the first send.
  // Only an explicit choice or an existing conversation should pin that selection.
  private followsDefault(binding: ChatBinding, busy: boolean) {
    return !this.menus.get(binding)?.explicit && !binding.sessionId && !binding.resumeId && !busy && !binding.cancelTransition;
  }

  defaultChanged(sessions: ChatSessions, provider: ProviderKind, id: string, source: Webview,
    invalidateCodex: (binding: ChatBinding) => void) {
    for (const binding of sessions.pages) {
      if (binding.provider !== provider || binding.supplierId === id || binding.supplierId === undefined) continue;
      const busy = !!binding.followUpId || sessions.ids(binding, true).length > 0;
      if (!this.followsDefault(binding, busy)) continue;
      // The next send can arrive before a background panel refreshes its menu.
      binding.supplierId = id;
      binding.claudeThinking = undefined;
      this.menus.delete(binding);
      if (provider === 'codex') invalidateCodex(binding);
      if (binding.page.view !== source) void this.refreshMenu(binding.page.view);
    }
  }

  private async refreshMenu(view: Webview) {
    try {
      await view.postMessage({ type: 'session-suppliers-refresh', detail: 'global-provider' });
    } catch {
      // A disposed or reloading panel refreshes on ready/focus. The switch already committed.
    }
  }

  menu(binding: ChatBinding, busy: boolean, choice?: { id:string; token:string; session:string | null; thinkingEnabled?:boolean }) {
    const { provider, sessionId, page } = binding;
    if (provider !== 'claude' && provider !== 'codex') throw new Error('unsupported_supplier');
    const catalog = supplierCatalog(provider);
    const root = provider === 'claude' ? claudeConfigDirectory() : codexConfigDirectory();
    const before = bookmark(this.context,binding);
    const prior = this.menus.get(binding);
    const fresh = prior?.view === page.view && prior.session === sessionId
      && prior.bookmark === before?.snapshot.version && prior.root === root
      && prior.version === catalog.version && prior.nativeVersion === catalog.nativeVersion
      && prior.expires > Date.now();
    if (choice && (!fresh || prior.token !== choice.token || choice.session !== (sessionId || null)
      || binding.cancelTransition)) throw new Error('stale_supplier');
    const followDefault = this.followsDefault(binding, busy);
    const id = choice?.id ?? (followDefault ? catalog.current : binding.supplierId || catalog.current);
    if (choice) checkedRoute(catalog,id);
    const display = provider === 'claude' ? claudeDisplay(catalog,id) : {};
    const toggle = choice?.thinkingEnabled;
    if (toggle !== undefined && (provider !== 'claude' || id !== binding.supplierId)) {
      throw new Error('invalid_thinking_target');
    }
    const selecting = !!choice && toggle === undefined;
    const version = selecting ? remember(before,id) : before?.snapshot.version;
    if (id !== binding.supplierId) binding.claudeThinking = undefined;
    if (toggle !== undefined) binding.claudeThinking = toggle;
    binding.supplierId = id;
    const token = fresh && !choice ? prior.token : randomUUID();
    this.menus.set(binding, { token, view:page.view, session:sessionId, explicit:selecting || !!prior?.explicit, version:catalog.version,
      nativeVersion:catalog.nativeVersion, expires:Date.now()+300000, root, bookmark:version });
    return { sessionId:sessionId || null, bindingToken:token, suppliers:catalog.suppliers,
      ...(choice && { previousBindingToken:choice.token }),
      ...(provider === 'claude' && { runtimeSessionEpoch:claudeTarget(binding).runtimeSessionEpoch }), supplierId:id,
      busy, activeSupplierId:busy ? binding.activeSupplier?.supplierId : id, ...display,
      ...(provider === 'claude' && binding.claudeThinking !== undefined && { thinkingEnabled:binding.claudeThinking }) };
  }
}

export function supplierForTurn(binding: ChatBinding): SupplierRoute {
  const { provider } = binding;
  if (provider !== 'claude' && provider !== 'codex') throw new Error('unsupported_supplier');
  const catalog = supplierCatalog(provider,{selected:binding.supplierId});
  const id = binding.supplierId || catalog.current;
  const route = checkedRoute(catalog,id);
  binding.supplierId = id;
  return route;
}
