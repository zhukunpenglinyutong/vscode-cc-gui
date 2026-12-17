import { randomUUID } from 'crypto';
import { join } from 'path';
import * as vscode from 'vscode';
import { getStaticTOMLValue, parseTOML, type AST } from 'toml-eslint-parser';
import { callWindowFunction } from '../handlers/helpers';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from './ChatSessions';
import { codexConfigDirectory } from './CodexSettingsStore';
import { isRecord } from './codemossJsonStore';
import { commitConfig, ConfigError, readSnapshot } from './configTransaction';
import { evidenceOwner } from './PageChannel';

const actions = new Map([
  ['add_codex_mcp_server', 'Add'], ['update_codex_mcp_server', 'Update'],
  ['toggle_codex_mcp_server', 'Toggle'], ['delete_codex_mcp_server', 'Delete'],
]);
const list = 'get_codex_mcp_servers';
const validName = /^[a-zA-Z0-9_-]{1,100}$/;

export function parseCodexMcp(content: string) {
  const tables = new Map<string, AST.TOMLTable>();
  const nested = new Set<string>();
  for (const entry of parseTOML(content, { tomlVersion: '1.0' }).body[0].body) {
    if (entry.type === 'TOMLKeyValue') {
      if (getStaticTOMLValue(entry.key)[0] === 'mcp_servers') throw new ConfigError('Use MCP tables.');
      continue;
    }
    const [group, id, extra] = entry.resolvedKey;
    if (group !== 'mcp_servers') continue;
    if (id === undefined && entry.kind === 'standard' && !entry.body.length) continue;
    if (typeof id !== 'string' || entry.kind !== 'standard') throw new ConfigError('Invalid MCP server table.');
    if (extra !== undefined) nested.add(id);
    else tables.set(id, entry);
  }
  const servers = new Map<string, { enabled: boolean; editable: boolean; table: AST.TOMLTable }>();
  for (const [name, table] of tables) {
    let enabled = true;
    let editable = !nested.has(name);
    for (const item of table.body) {
      const [key, child] = getStaticTOMLValue(item.key);
      if (child !== undefined || !['enabled', 'command', 'args', 'url'].includes(key)) editable = false;
      if (key !== 'enabled') continue;
      const value = getStaticTOMLValue(item.value);
      if (child !== undefined || typeof value !== 'boolean') throw new ConfigError('Invalid MCP switch.');
      enabled = value;
    }
    servers.set(name, { enabled, editable, table });
  }
  return { servers, nested };
}

function literal(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !/[\u0000-\u001f\u007f]/.test(value);
}

export function mcpTransport(input: unknown) {
  if (!isRecord(input)) return;
  if (Object.keys(input).length === 1 && literal(input.url)) {
    const url = new URL(input.url);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return;
    return { url: input.url };
  }
  const args = input.args === undefined ? [] : input.args;
  if (Object.keys(input).every(k => k === 'command' || k === 'args') && literal(input.command)
      && Array.isArray(args) && args.every(literal)) return { command: input.command, args };
}

function patchTable(source: string, table: AST.TOMLTable, fields: Record<string, unknown>, newline: string) {
  const values = new Map(Object.entries(fields));
  const edits: { range: [number, number]; value: string }[] = [];
  for (const item of table.body) {
    const [key] = getStaticTOMLValue(item.key);
    if (values.has(key)) {
      edits.push({ range: item.value.range, value: JSON.stringify(values.get(key)) });
      values.delete(key);
    } else if (key !== 'enabled' && !('enabled' in fields)) {
      throw new ConfigError('Cannot change transport type in an existing entry.');
    }
  }
  let result = source;
  if (values.size) {
    const lines = [...values].map(([key, value]) => key + ' = ' + JSON.stringify(value));
    // TOMLTable.range ends before an inline comment on the final field.
    const nextLine = source.indexOf('\n', table.range[1]);
    result = nextLine < 0 ? source + newline + lines.join(newline)
      : source.slice(0, nextLine + 1) + lines.join(newline) + newline + source.slice(nextLine + 1);
  }
  for (const { range: [start, stop], value } of edits.reverse()) {
    result = result.slice(0, start) + value + result.slice(stop);
  }
  return result;
}

/** Keep secrets, custom settings, and nested TOML out of the Webview. Never
 * redirect credentials by editing the transport of a customized server. */
export function changeCodexMcp(source: string, action: string, id: string, input: Record<string, unknown>) {
  const { servers, nested } = parseCodexMcp(source);
  const target = servers.get(id);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  if (action === 'Toggle') {
    if (!target || typeof input.enabled !== 'boolean' || input.enabled === target.enabled) return;
    return patchTable(source, target.table, { enabled: input.enabled }, newline);
  }
  if (action === 'Delete') {
    if (!target?.editable) return;
    return source.slice(0, target.table.range[0]) + source.slice(target.table.range[1]);
  }
  const fields = mcpTransport(input.server);
  if (!fields) return;
  if (action === 'Update') return target?.editable ? patchTable(source, target.table, fields, newline) : undefined;
  if (action !== 'Add' || target || nested.has(id)) return;
  const lines = Object.entries(fields).map(([key, value]) => key + ' = ' + JSON.stringify(value));
  return source + (source && !source.endsWith('\n') ? newline : '') + '[mcp_servers.' + id + ']' + newline
    + lines.join(newline) + newline;
}

function snapshot() {
  return readSnapshot(join(codexConfigDirectory(), 'config.toml'));
}

interface Challenge {
  version: string;
  file: string;
  stamp?: string;
  used?: boolean;
}

export class CodexMcpConfig {
  private readonly views = new WeakMap<vscode.Webview, Challenge>();
  constructor(private readonly authorized: () => boolean) {}

  supports(event: string) { return event === list || actions.has(event); }

  invalidate(webview: vscode.Webview) { this.views.delete(webview); }

  private read(webview: vscode.Webview, requestId: unknown) {
    if (typeof requestId !== 'string' || !/^[\w.-]{1,160}$/.test(requestId)) return false;
    this.views.delete(webview);
    const publish = (payload: object) => callWindowFunction(webview, 'onCodexNativeData',
      { requestType: list, requestId, ...payload });
    if (!this.authorized()) {
      publish({ error: 'unauthorized' });
      return true;
    }
    try {
      const before = snapshot();
      const { servers } = parseCodexMcp(before.content ?? '');
      const version = randomUUID();
      this.views.set(webview, { version, file: before.path, stamp: before.version });
      publish({ version, data: Array.from(servers, ([name, { enabled, editable }]) => ({ name, enabled, editable }))
        .filter(entry => validName.test(entry.name)) });
    } catch {
      publish({ error: 'invalid_config' });
    }
    return true;
  }

  async handle(message: BridgeMessage, binding: ChatBinding, input: Record<string, unknown>) {
    const { event, webview } = message;
    if (event === list) return this.read(webview, input.requestId);
    const action = actions.get(event);
    const token = this.views.get(webview);
    const { id } = input;
    if (!action || !message.confirmed || !token || token.used || token.version !== input.version || !this.authorized()
        || typeof id !== 'string' || !validName.test(id) || input.oldId !== undefined) return false;
    token.used = true;
    try {
      const before = snapshot();
      if (before.path !== token.file || before.version !== token.stamp) return false;
      const content = changeCodexMcp(before.content ?? '', action, id, input);
      if (content === undefined || content === before.content) return false;
      parseCodexMcp(content);
      const deadline = Date.now() + 25_000;
      const detail = action === 'Add' || action === 'Update' ? JSON.stringify(input.server)
        : action === 'Toggle' ? 'enabled = ' + String(input.enabled) : 'Remove this server from config.toml.';
      const approved = await vscode.window.showWarningMessage(action + ' Codex MCP server “' + id + '”?', {
        modal: true, detail: detail + '\nOnly apply trusted changes. Reloading MCP may start commands.',
      }, 'Apply');
      if (approved !== 'Apply' || Date.now() > deadline || !vscode.workspace.isTrusted || !this.authorized()
          || !evidenceOwner(webview) || binding.page.view !== webview || this.views.get(webview) !== token
          || snapshot().path !== before.path) return false;
      commitConfig([{ before, content }]);
      return true;
    } catch {
      // No raw paths, commands, credentials or disk errors cross the bridge.
      return false;
    } finally {
      if (this.views.get(webview) === token) this.views.delete(webview);
    }
  }
}
