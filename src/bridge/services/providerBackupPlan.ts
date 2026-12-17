import { createHash } from 'crypto';
import { isRecord } from './codemossJsonStore.ts';
import type { CodexSettingsStore } from './CodexSettingsStore.ts';
import { BackupError, boundedTree } from './providerBackupCodec.ts';
import { CLAUDE_CLI, CLAUDE_LOCAL, CODEX_CLI, orderedIds, type Provider,
  type ProviderKind, type ProviderSection } from './providerChanges.ts';

const special = new Set([CLAUDE_CLI, CLAUDE_LOCAL, CODEX_CLI, '__disabled__']);
const protectedKeys = new Set([
  'CODEX_USE_STDIN', 'CODEX_MODEL', 'CODEX_SANDBOX_MODE', 'CODEX_SANDBOX', 'CODEX_APPROVAL_POLICY',
  'CODEX_CI', 'CODEX_SANDBOX_NETWORK_DISABLED', 'CODEX_HOME', 'CLAUDE_SESSION_ID', 'CLAUDE_PERMISSION_DIR',
  'HOME', 'PATH', 'TMPDIR', 'TEMP', 'TMP', 'IDEA_PROJECT_PATH', 'PROJECT_PATH', 'CLAUDE_USE_STDIN',
  'USERPROFILE', 'NODE_OPTIONS', 'NODE_PATH', 'CLAUDE_CONFIG_DIR', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES',
]);

function virtual(row: Provider) {
  return (typeof row.id === 'string' && special.has(row.id))
    || row.isLocalProvider === true || row.isCliLoginProvider === true || row.isCodexCliLoginProvider === true;
}

function normalizedEnvironment(raw: unknown) {
  if (!Array.isArray(raw)) throw new BackupError();
  const keys = new Set<string>();
  return raw.map(entry => {
    if (!isRecord(entry) || typeof entry.key !== 'string' || typeof entry.value !== 'string'
      || entry.value.length > 16384 || entry.value.includes('\0')) throw new BackupError();
    const key = entry.key.trim(), upper = key.toUpperCase();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || keys.has(upper) || protectedKeys.has(upper)) {
      throw new BackupError();
    }
    keys.add(upper);
    return { key, value: entry.value };
  });
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim();
}

// IDs, authorization, activation, cc-switch links and legacy credential markers
// are intentionally not portable. A name match never authorizes replacement.
function portable(kind: ProviderKind, row: unknown, codex: CodexSettingsStore) {
  if (!isRecord(row) || virtual(row) || !nonBlank(row.name) || row.name.length > 4096) throw new BackupError();
  const provider: Provider = { name: row.name };
  for (const key of ['remark', 'websiteUrl', 'category']) {
    if (row[key] == null) continue;
    if (typeof row[key] !== 'string') throw new BackupError();
    provider[key] = row[key];
  }
  if (row.customModels != null) {
    if (!Array.isArray(row.customModels)
      || row.customModels.some(m => !isRecord(m) || !nonBlank(m.id) || !nonBlank(m.label))) throw new BackupError();
    provider.customModels = row.customModels;
  }
  const identity: Provider = { customModels: provider.customModels ?? [] };
  if (kind === 'claude') {
    const settings = row.settingsConfig;
    if (!isRecord(settings) || (settings.env != null && (!isRecord(settings.env)
      || Object.values(settings.env).some(value => !['string', 'boolean', 'number'].includes(typeof value))))) {
      throw new BackupError();
    }
    identity.settingsConfig = provider.settingsConfig = settings;
  } else {
    for (const key of ['configToml', 'authJson']) if (row[key] != null) provider[key] = row[key];
    Object.assign(identity, codex.backupSignature(provider));
    for (const key of ['messageEnvVars', 'mcpEnvVars']) {
      const env = normalizedEnvironment(row[key] ?? []);
      identity[key] = Object.fromEntries(env.map(item => [item.key, item.value]));
      if (row[key] != null) provider[key] = env;
    }
  }
  boundedTree(provider);
  const text = JSON.stringify(identity, (_, value: unknown) => isRecord(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return { name: row.name, provider, signature: createHash('sha256').update(text).digest('hex') };
}

function checkCount(count: number) {
  if (!count) throw new BackupError('empty');
  if (count > 2000) throw new BackupError('tooLarge');
}

function existing(kind: ProviderKind, section: ProviderSection, codex: CodexSettingsStore) {
  const valid = [];
  const skipped: number[] = [];
  let index = 0;
  for (const id of orderedIds(section)) {
    const row = section.providers[id];
    if (special.has(id) || virtual(row)) continue;
    index++;
    try { valid.push(portable(kind, row, codex)); }
    catch (error) {
      if (!(error instanceof BackupError)) throw error;
      // Leave malformed legacy entries untouched, reporting their positions.
      skipped.push(index);
    }
  }
  return { valid, skipped };
}

export function planExport(kind: ProviderKind, section: ProviderSection, codex: CodexSettingsStore) {
  const { valid, skipped } = existing(kind, section, codex);
  if (!valid.length && skipped.length) throw new BackupError();
  checkCount(valid.length);
  return { payload: { providers: valid.map(row => row.provider) }, skipped };
}

export interface ImportRow {
  name: string;
  status: 'new' | 'conflict' | 'duplicate' | 'invalid';
  provider?: Provider;
}

export function planImport(kind: ProviderKind, section: ProviderSection, codex: CodexSettingsStore,
  rows: unknown, ccSwitch: boolean): ImportRow[] {
  if (!Array.isArray(rows)) throw new BackupError();
  checkCount(rows.length);
  const { valid } = existing(kind, section, codex);
  const signatures = new Set(valid.map(row => row.signature));
  const names = new Set(Object.values(section.providers).map(row => row.name));
  return rows.map((row: unknown) => {
    try {
      const { name, provider, signature } = portable(kind, row, codex);
      if (signatures.has(signature)) return { name, status: 'duplicate' };
      const conflict = names.has(name) || (ccSwitch && isRecord(row) && typeof row.id === 'string'
        && Object.prototype.hasOwnProperty.call(section.providers, row.id));
      names.add(name);
      signatures.add(signature);
      return { name, status: conflict ? 'conflict' : 'new', provider };
    } catch (error) {
      // cc-switch can contain unrelated broken rows. A malformed CCGUI
      // backup, on the other hand, must be rejected as a whole.
      if (!ccSwitch || !(error instanceof BackupError)) throw error;
      return { name: '', status: 'invalid' };
    }
  });
}
