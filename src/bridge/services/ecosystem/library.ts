import { randomUUID } from 'crypto';
import { join } from 'path';
import { codemossConfigPath, isRecord } from '../codemossJsonStore';
import { commitConfig } from '../configTransaction';
import { parseObject } from '../hooks/declarations';
import { ensure, patch, snapshot, type Source, type Input, type Catalog } from './catalog';

function fields(name: unknown, body: unknown, agent: boolean) {
  ensure(typeof name === 'string' && name.trim() && name.length <= (agent ? 20 : 30)
    && !/[\u0000-\u001f]/.test(name));
  ensure(typeof body === 'string' && body.length <= 100000 && !body.includes('\0'));
  return { name, body };
}

// IDs from a native catalog are authoritative. Imported or new records always receive a fresh ID.
export function library(source: Source): Catalog {
  const { tab, project, workspace, engine } = source;
  const agent = tab === 'agents';
  const key = agent ? 'prompt' : 'content';
  const file = agent ? 'agent.json' : 'prompt.json';
  const before = snapshot(project ? join(workspace, '.codemoss', file) : codemossConfigPath(file));
  const { value } = parseObject(before.content ?? '{}');
  const entries = value[tab] === undefined ? {} : value[tab];
  ensure(isRecord(entries));
  const rows = Object.entries(entries).flatMap(([id, row]) => {
    ensure(isRecord(row) && id && id.length <= 256 && !(id in Object.prototype));
    if (!agent && (row.provider ?? 'claude') !== engine) return [];
    return [{ id, ...fields(row.name, row[key] ?? '', agent) }];
  });
  return {
    rows, files: [before], change(data: Input) {
      const item = rows.find(r => r.id === data.id);
      const id = item?.id ?? randomUUID();
      const prior = entries[id];
      if (data.action === 'add') ensure(data.id === undefined && !prior);
      else ensure(item && isRecord(prior));
      let content = before.content ?? '{}\n';
      if (data.action === 'delete') {
        content = patch(content, [tab, id], undefined);
        if (agent && value.selectedAgentId === id) content = patch(content, ['selectedAgentId'], undefined);
      } else {
        ensure(data.action === 'edit' || data.action === 'add');
        const { name, body } = fields(data.name, data.body, agent);
        const initial = isRecord(prior) ? prior : { id, createdAt: Date.now(), ...(!agent && { provider: engine }) };
        if (data.action === 'add') {
          content = patch(content, [tab, id], { ...initial, name, [key]: body, updatedAt: Date.now() });
        } else {
          for (const [field, v] of Object.entries({ name, [key]: body, updatedAt: Date.now() })) {
            content = patch(content, [tab, id, field], v);
          }
        }
      }
      parseObject(content);
      ensure(Buffer.byteLength(content) <= 4 * 1024 * 1024, 'large');
      return { target: before.path, detail: item?.name ?? String(data.name), commit: () => commitConfig([{ before, content }]) };
    }
  };
}
