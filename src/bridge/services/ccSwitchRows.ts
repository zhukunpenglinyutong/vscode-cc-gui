import { createRequire } from 'module';
import { join } from 'path';
import { getStaticTOMLValue } from 'toml-eslint-parser';
import { isRecord } from './codemossJsonStore.ts';
import { checkedProviderDocument } from './CodexSettingsStore.ts';
import { codexToolKeys, hasCodexTools } from './codexProviderToml.ts';
import { BackupError, backupLimit, backupObject } from './providerBackupCodec.ts';

// CC Switch can save the entire CLI file. Exclude tool declarations from the
// imported copy before deduplication, without interpreting comments or strings.
function providerFragment(source: string) {
  const { configToml, entries } = checkedProviderDocument(source);
  if (!isRecord(configToml) || !hasCodexTools(configToml)) return source;
  if (!['model_provider', 'model', 'openai_base_url'].some(key => key in configToml)) throw new BackupError();
  const parts: string[] = [];
  let offset = 0;
  for (const entry of entries) {
    const [root] = entry.type === 'TOMLKeyValue' ? getStaticTOMLValue(entry.key) : entry.resolvedKey;
    if (typeof root !== 'string' || !codexToolKeys.has(root)) continue;
    parts.push(source.slice(offset, entry.range[0]));
    offset = entry.range[1];
  }
  return parts.join('') + source.slice(offset);
}

function readRow(value: unknown) {
  if (!isRecord(value) || typeof value.settings_config !== 'string' || typeof value.id !== 'string') return null;
  try {
    const settings = backupObject(value.settings_config);
    if (!settings.config || typeof settings.config !== 'string' || (settings.auth != null && !isRecord(settings.auth))) {
      return null;
    }
    return { id: value.id, name: value.name || value.id, configToml: providerFragment(settings.config),
      authJson: JSON.stringify(settings.auth ?? {}), remark: value.notes, websiteUrl: value.website_url };
  } catch (error) {
    if (error instanceof BackupError) return null;
    throw error;
  }
}

interface Database {
  exec(query: string): unknown;
  close(): void;
}
interface SqlRuntime {
  Database: new (data: Uint8Array) => Database;
}

function resultSet(raw: unknown) {
  if (!Array.isArray(raw) || !raw.length) throw new BackupError('empty');
  const first: unknown = raw[0];
  if (!isRecord(first) || !Array.isArray(first.columns) || !Array.isArray(first.values)
    || !first.columns.every(col => typeof col === 'string')) throw new BackupError();
  return { columns: first.columns, values: first.values };
}

function isRuntime(value: unknown): value is SqlRuntime {
  return isRecord(value) && typeof value.Database === 'function';
}

// Use the WASM copy bundled next to the bridge. Never open the source DB for
// writing, execute stored views or print raw sql.js diagnostics to the bridge.
export async function ccSwitchRows(bytes: Buffer, extensionPath: string) {
  const load = createRequire(join(extensionPath, 'ai-bridge', 'package.json'));
  const init: unknown = load('./node_modules/sql.js/dist/sql-wasm.js');
  if (typeof init !== 'function') throw new BackupError();
  const sql: unknown = await init({ print() {}, printErr() {} });
  if (!isRuntime(sql)) throw new BackupError();
  const db = new sql.Database(bytes);
  try {
    const tables = db.exec("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; SELECT 1 FROM pragma_table_list WHERE name='providers' AND type='table'");
    if (!Array.isArray(tables) || !tables.length) throw new BackupError();
    const metadata = resultSet(db.exec("SELECT name FROM pragma_table_xinfo('providers') WHERE hidden=0"));
    const fields = new Set(metadata.values.map((row: unknown) => Array.isArray(row) ? row[0] : undefined));
    if (!['app_type', 'id', 'name', 'settings_config'].every(field => fields.has(field))) throw new BackupError();
    const extras = ['notes', 'website_url'].filter(field => fields.has(field));
    const projection = ['id', 'name', 'settings_config', ...extras].join(',');
    const { columns, values } = resultSet(db.exec("SELECT " + projection + " FROM providers WHERE app_type='codex' LIMIT 2001"));
    if (values.length > 2000 || Buffer.byteLength(JSON.stringify(values)) > backupLimit) throw new BackupError('tooLarge');
    return values.map((row: unknown) => Array.isArray(row)
      ? readRow(Object.fromEntries(columns.map((key, i) => [key, row[i]]))) : null);
  } finally { db.close(); }
}
