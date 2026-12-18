import { ConfigError } from './configTransaction.ts';
import { isRecord, jsonObject } from './codemossJsonStore.ts';

export const CLAUDE_LOCAL = '__local_settings_json__';
export const CLAUDE_CLI = '__cli_login__';
export const CODEX_CLI = '__codex_cli_login__';
const BUILTINS = [CLAUDE_LOCAL, CLAUDE_CLI, CODEX_CLI, '__disabled__'];

export class ProviderConflict extends ConfigError {
  readonly code = 'PROVIDER_CONFLICT';
}

export type ProviderKind = 'claude' | 'codex';
export type Provider = Record<string, unknown>;
export interface ProviderSection {
  current: string;
  providers: Record<string, Provider>;
  providerOrder?: string[];
  localConfigAuthorized?: boolean;
  /** These fields were already present on disk and skipped during activation. */
  ccguiLocalPreferences?: { id: string; fields: string[] };
}
export type ProviderChange =
  | { action: 'switch' | 'delete'; id: string }
  | { action: 'add' | 'update'; id: string; provider: Provider }
  | { action: 'revoke'; fallbackId: string | null }
  | { action: 'sort'; ids: string[] }
  | { action: 'import'; providers: Provider[] };

export function validProviderId(id: unknown): id is string {
  return typeof id === 'string' && id.trim().length > 0 && id === id.trim() && !(id in Object.prototype);
}

function stored(provider: Provider, id: string): Provider {
  if (!validProviderId(id) || BUILTINS.includes(id)) throw new ConfigError('Invalid or reserved provider ID.');
  const copy: Provider = { ...provider, id };
  for (const key of ['isActive', 'isBuiltin', 'isLocalProvider', 'isCliLoginProvider', 'isCodexCliLoginProvider', 'requestId']) {
    delete copy[key];
  }
  return copy;
}

export function orderedIds(section: ProviderSection): string[] {
  const ids = Object.keys(section.providers);
  const existing = section.providerOrder?.filter(id => ids.includes(id)) ?? [];
  return [...new Set([...existing, ...ids])];
}

export function migrateProviders(section: ProviderSection, legacy: unknown[], selected?: string): void {
  if (section.current || section.providerOrder || Object.keys(section.providers).length || section.localConfigAuthorized) return;
  for (const item of legacy) {
    if (!isRecord(item) || !validProviderId(item.id)) continue;
    if (item.isActive) {
      section.current = item.id;
      if (item.id === CODEX_CLI) section.localConfigAuthorized = true;
    }
    if (!BUILTINS.includes(item.id)) section.providers[item.id] = stored(item, item.id);
  }
  if (selected) section.current = selected;
}

function importEntries(section: ProviderSection, incoming: Provider[]): void {
  for (const row of incoming) {
    const id = row.id || row.name;
    if (!validProviderId(id)) throw new ConfigError('Invalid imported provider ID.');
    const raw = row.settingsConfig ?? row.settings_config;
    const settingsConfig = typeof raw === 'string' ? jsonObject(raw, 'provider settings') : raw;
    if (!isRecord(settingsConfig)) throw new ConfigError('Invalid imported Claude settings.');
    const provider = { ...section.providers[id], ...row, settingsConfig, source: row.source || 'cc-switch', name: row.name || id };
    section.providers[id] = stored(provider, id);
    if (row.isActive === true) section.current = id;
  }
}

/** Mutate only the request-local snapshot. The store commits it after CLI settings. */
export function changeSection(kind: ProviderKind, section: ProviderSection, change: ProviderChange): void {
  const { providers } = section;
  const current = section.current;
  switch (change.action) {
    case 'switch': {
      const builtins = kind === 'claude' ? [CLAUDE_LOCAL, CLAUDE_CLI, '__disabled__'] : [CODEX_CLI];
      if (!validProviderId(change.id) || (!builtins.includes(change.id) && !providers[change.id])) {
        throw new ConfigError('Provider was not found. Refresh the list.');
      }
      section.current = change.id === '__disabled__' ? '' : change.id;
      break;
    }
    case 'revoke':
      // Empty current with no entries means an unconfigured native account.
      // Explicit revocation must remain disabled even for the last account.
      if (change.fallbackId === null) {
        section.current = '__disabled__';
      } else if (current === CODEX_CLI) {
        section.current = orderedIds(section).find(id => id === change.fallbackId) ?? orderedIds(section)[0] ?? '';
      }
      break;
    case 'delete':
      if (!providers[change.id]) throw new ConfigError('Cannot delete this provider.');
      delete providers[change.id];
      if (current === change.id) section.current = kind === 'codex' ? orderedIds(section)[0] ?? '' : '';
      break;
    case 'add':
    case 'update': {
      const exists = !!providers[change.id];
      if (exists !== (change.action === 'update')) throw new ConfigError('Provider list has changed. Refresh and retry.');
      providers[change.id] = stored({ ...providers[change.id], ...change.provider }, change.id);
      break;
    }
    case 'sort':
      section.providerOrder = [...new Set([...change.ids.filter(id => providers[id]), ...orderedIds(section)])];
      return;
    case 'import':
      importEntries(section, change.providers);
      break;
  }
  if (kind === 'codex' && (change.action === 'switch' || change.action === 'revoke' || current !== section.current)) {
    section.localConfigAuthorized = section.current === CODEX_CLI;
  }
  section.providerOrder = orderedIds(section);
}
