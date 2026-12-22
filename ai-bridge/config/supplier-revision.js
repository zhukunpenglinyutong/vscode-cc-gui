import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function managedSupplierRevision(supplierId, provider, nativeVersion) {
  return digest({ supplierId, provider, nativeVersion });
}

// A new account may keep the same login ID. Compare file identity in both
// processes, without reading OAuth tokens or touching the OS credential store.
export function nativeSupplierRevision(engine, id, directory) {
  const claude = engine === 'claude';
  const root = directory ?? ((claude ? process.env.CLAUDE_CONFIG_DIR : process.env.CODEX_HOME)?.trim()
    || join(homedir(), claude ? '.claude' : '.codex'));
  const files = claude ? ['settings.json', '.credentials.json'] : ['config.toml', 'auth.json'];
  const versions = files.map(name => {
    const stat = statSync(join(root, name), { bigint:true, throwIfNoEntry:false });
    if (!stat) return null;
    if (!stat.isFile()) throw new Error('invalid_supplier_file');
    return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
  });
  return digest({ engine, id, root, versions });
}
