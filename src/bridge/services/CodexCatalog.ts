import type { BridgeMessage } from '../types';
import { callWindowArgs, callWindowFunction } from '../handlers/helpers';
import type { ChatBinding } from './ChatSessions';
import type { CodexCall } from './CodexRuntime';
import { isRecord, jsonObject } from './codemossJsonStore';
import { nativeModels, nativeQuota, nativeServers, nativeSkills } from './codexNativeCatalog';
import { CodexMcpConfig } from './CodexMcpConfig';
import { evidenceOwner } from './PageChannel';

const methods = new Map([
  ['codex_native_list_models', 'codex.listModels'],
  ['codex_native_list_skills', 'codex.listSkills'],
  ['codex_native_mcp_status', 'codex.getMcpStatus'],
  ['codex_native_mcp_reload', 'codex.reloadMcp'],
]);

interface CatalogPage {
  id: string;
  cwd: string;
  view: BridgeMessage['webview'];
  expires: number;
  cursor?: string | null;
  cursors: Set<string>;
  granted: Set<string>;
}

function requestParams(input: Record<string, unknown>, method: string, cwd: string) {
  if (input.cwd && input.cwd !== cwd) return;
  const params = input.params === undefined ? {} : input.params;
  if (!isRecord(params) || Object.keys(params).some(key => !['cursor', 'forceReload'].includes(key))) return;
  const { cursor, forceReload } = params;
  if (cursor !== undefined && (method === 'codex.reloadMcp' || typeof cursor !== 'string' || !cursor || cursor.length > 8192)) return;
  if (forceReload !== undefined && (method !== 'codex.listSkills' || typeof forceReload !== 'boolean')) return;
  return { cursor, params };
}

function project(method: string, rows: unknown[], granted: Set<string>, cwd: string) {
  if (method === 'codex.listModels') {
    const models = nativeModels(rows);
    for (const model of models) if (model.supportedReasoningEfforts.includes('ultra')) granted.add(model.id);
    return models;
  }
  if (method === 'codex.listSkills') {
    const groups = nativeSkills(rows, cwd);
    for (const { skills } of groups) {
      for (const skill of skills) if (skill.enabled) granted.add(JSON.stringify([skill.name, skill.path]));
    }
    return groups;
  }
  return nativeServers(rows);
}

/** A complete catalog belongs to one chat binding. Older pages and failed
 * refreshes must not grant capabilities to a replacement model or login. */
export class CodexCatalog {
  private readonly pages = new WeakMap<ChatBinding, Map<string, CatalogPage>>();
  private readonly mcp: CodexMcpConfig;

  constructor(private readonly call: CodexCall, authorized: () => boolean = () => false) {
    this.mcp = new CodexMcpConfig(authorized);
  }

  supports(event: string) {
    return methods.has(event) || event === 'get_codex_subscription_quota' || this.mcp.supports(event);
  }

  invalidate(binding: ChatBinding) {
    this.pages.delete(binding);
    this.mcp.invalidate(binding.page.view);
  }

  private grants(binding: ChatBinding, method: string, key: string, cwd?: string) {
    const page = this.pages.get(binding)?.get(method);
    return page?.cursor === null && (cwd === undefined || page.cwd === cwd) && page.view === binding.page.view && page.granted.has(key);
  }

  allowsEffort(binding: ChatBinding, model: string, effort: string) {
    return effort !== 'ultra' || this.grants(binding, 'codex.listModels', model);
  }

  skills(binding: ChatBinding, value?: unknown, cwd = binding.cwd) {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return;
    const selected = [];
    for (const item of value) {
      if (!isRecord(item) || typeof item.name !== 'string' || typeof item.path !== 'string'
          || !this.grants(binding, 'codex.listSkills', JSON.stringify([item.name, item.path]), cwd)) return;
      selected.push({ name: item.name, path: item.path });
    }
    return selected;
  }

  private async quota({ webview, content }: BridgeMessage, binding: ChatBinding) {
    if (!/^[1-9][0-9]{0,14}$/.test(content)) return false;
    let response: unknown;
    if (binding.provider === 'codex') {
      try { response = await this.call(binding, 'codex.getRateLimits'); }
      catch { /* Older CLIs and logged-out accounts can have no subscription data. */ }
    }
    callWindowArgs(webview, 'updateCodexSubscriptionQuota', [JSON.stringify(nativeQuota(response)), content]);
    return true;
  }

  async handle(message: BridgeMessage, binding: ChatBinding, cwd = binding.cwd): Promise<boolean> {
    const { event, content, webview } = message;
    if (webview !== binding.page.view || !evidenceOwner(webview)) return false;
    if (event === 'get_codex_subscription_quota') return this.quota(message, binding);
    if (binding.provider !== 'codex') return false;
    let input;
    try { input = jsonObject(content, 'Codex catalog request'); } catch { return false; }
    if (this.mcp.supports(event)) return this.mcp.handle(message, binding, input);
    const method = methods.get(event);
    const id = input.requestId;
    if (!method || typeof id !== 'string' || !/^[\w.-]{1,160}$/.test(id)) return false;
    const base = { requestType: event, requestId: id, source: 'native', cwd: binding.cwd,
      ...(method === 'codex.listSkills' && { cwd, cwdExplicit: true }) };
    const publish = (result: object) => callWindowFunction(webview, 'onCodexNativeData', { ...base, ...result });
    const request = requestParams(input, method, binding.cwd);
    if (!request) {
      publish({ error: 'Invalid Codex request. Refresh this view.' });
      return true;
    }
    try {
      const result = await this.read(binding, id, method, request, cwd);
      if (result) publish(result);
    } catch {
      publish({ error: 'Codex request failed. Check CLI access and refresh.' });
    }
    return true;
  }

  private async read(binding: ChatBinding, id: string, method: string,
    request: { cursor?: string; params: Record<string, unknown> }, cwd: string) {
    const catalog = this.pages.get(binding) ?? new Map<string, CatalogPage>();
    this.pages.set(binding, catalog);
    if (!request.cursor) catalog.set(method, {
      id, cwd, view: binding.page.view, expires: Date.now() + (method === 'codex.listModels' ? 15_000 : 45_000),
      cursors: new Set(), granted: new Set(),
    });
    const page = catalog.get(method);
    if (!page || page.view !== binding.page.view || page.cwd !== cwd || page.id !== id
        || page.cursor !== request.cursor || page.expires <= Date.now()) {
      throw new Error('Stale catalog page');
    }
    page.cursor = undefined;
    try {
      const result = await this.call(binding, method, { params: request.params });
      if (catalog.get(method) !== page || this.pages.get(binding) !== catalog) return;
      if (page.view !== binding.page.view || !evidenceOwner(page.view)) {
        catalog.delete(method);
        return;
      }
      if (!isRecord(result) || result.error || Date.now() >= page.expires) throw new Error('Invalid response');
      if (method === 'codex.reloadMcp') {
        if (result.reloaded === false || result.success === false) throw new Error('Reload rejected');
        catalog.delete(method);
        return {};
      }
      if (!Array.isArray(result.data)) throw new Error('Missing data');
      const cursor = result.nextCursor ?? null;
      if (cursor !== null) {
        if (typeof cursor !== 'string' || !cursor || cursor.length > 8192 || page.cursors.has(cursor)
            || page.cursors.size >= 100) throw new Error('Invalid cursor');
        page.cursors.add(cursor);
      }
      const data = project(method, result.data, page.granted, page.cwd);
      page.cursor = cursor;
      return { data, nextCursor: cursor };
    } catch (error) {
      if (catalog.get(method) === page) catalog.delete(method);
      throw error;
    }
  }
}
