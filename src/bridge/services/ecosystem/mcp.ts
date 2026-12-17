import { homedir } from 'os';
import { join } from 'path';
import { claudeConfigOverride } from '../claudeConfigDirectory';
import { checkedProviderToml, codexConfigDirectory } from '../CodexSettingsStore';
import { changeCodexMcp, mcpTransport, parseCodexMcp } from '../CodexMcpConfig';
import { isRecord } from '../codemossJsonStore';
import { commitConfig, type ConfigSnapshot } from '../configTransaction';
import { parseObject } from '../hooks/declarations';
import { ensure, entryName, patch, snapshot, type Source, type Input, type Catalog, type Item } from './catalog';

function connection(data: Input, rows: Item[]) {
  const { action } = data;
  const id = action === 'add' ? data.name : data.id;
  ensure(entryName(id));
  const prior = rows.find(item => item.id === id);
  ensure(action === 'add' ? !prior : prior, 'conflict');
  if (action === 'toggle') {
    ensure(typeof data.enabled === 'boolean' && data.enabled !== prior?.enabled && prior?.toggleable !== false);
    return { id, op: 'Toggle', enabled: data.enabled, detail: id + ' · enabled = ' + data.enabled };
  }
  ensure(prior?.editable !== false, 'custom');
  if (action === 'delete') return { id, op: 'Delete', detail: id };
  ensure((action === 'add' || action === 'edit') && typeof data.body === 'string' && data.body.length <= 8192);
  const server = mcpTransport(parseObject(data.body).value);
  ensure(server);
  return { id, server, op: action === 'add' ? 'Add' : 'Update', detail: id + '\n' + JSON.stringify(server) };
}

function mutation(before: ConfigSnapshot, content: string, detail: string) {
  ensure(content !== before.content);
  ensure(Buffer.byteLength(content) <= 4 * 1024 * 1024, 'large');
  return { target: before.path, detail, commit: () => commitConfig([{ before, content }]) };
}

function codexServers(): Catalog {
  const before = snapshot(join(codexConfigDirectory(), 'config.toml'));
  const source = before.content ?? '';
  checkedProviderToml(source);
  const rows = Array.from(parseCodexMcp(source).servers, ([id, { enabled, editable }]) =>
    ({ id, name: id, enabled, editable, removable: editable })).filter(row => entryName(row.id));
  return {
    rows, files: [before], change(input) {
      const change = connection(input, rows);
      const content = changeCodexMcp(source, change.op, change.id, change);
      ensure(content);
      checkedProviderToml(content);
      parseCodexMcp(content);
      return mutation(before, content, change.detail);
    }
  };
}

function dict(v: unknown): Input {
  if (v === undefined) return {};
  ensure(isRecord(v));
  return v;
}

function disabled(v: unknown): string[] {
  if (v === undefined) return [];
  ensure(Array.isArray(v) && v.every(item => typeof item === 'string'));
  return v;
}

// Never reflect a server's args, headers, URL or environment into the Webview.
// Only plain transports can be replaced. Keep customized servers toggle-only.
export function mcp(source: Source): Catalog {
  if (source.engine === 'codex') return codexServers();
  const before = snapshot(join(claudeConfigOverride() ?? homedir(), '.claude.json'));
  const { value } = parseObject(before.content ?? '{}');
  const projects = dict(value.projects);
  const target = source.project ? dict(projects[source.workspace]) : value;
  const servers = dict(target.mcpServers);
  const inherited = source.project ? disabled(value.disabledMcpServers) : [];
  const off = new Set(disabled(target.disabledMcpServers));
  const rows = Object.entries(servers).flatMap(([id, server]) => {
    if (!entryName(id)) return [];
    ensure(isRecord(server));
    const editable = Object.keys(server).every(key => ['command', 'args', 'type', 'url'].includes(key))
      && (!server.type || server.type === 'stdio' || server.type === 'http');
    return [{
      id, name: id, editable, removable: editable,
      enabled: !off.has(id) && !inherited.includes(id), toggleable: !inherited.includes(id)
    }];
  });
  return {
    rows, files: [before], change(data) {
      const { id, op, server, enabled, detail } = connection(data, rows);
      const prefix = source.project ? ['projects', source.workspace] : [];
      const content = before.content ?? '{}\n';
      let updated: string;
      if (op === 'Toggle') {
        if (enabled) off.delete(id);
        else off.add(id);
        updated = patch(content, [...prefix, 'disabledMcpServers'], [...off]);
      } else {
        ensure(op === 'Delete' || server);
        const replacement = server && { type: server.url ? 'http' : 'stdio', ...server };
        updated = patch(content, [...prefix, 'mcpServers', id], replacement);
      }
      parseObject(updated);
      return mutation(before, updated, detail);
    }
  };
}
