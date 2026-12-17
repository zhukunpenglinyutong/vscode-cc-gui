import * as os from 'os';
import { randomUUID } from 'crypto';
import * as path from 'path';
import type * as vscode from 'vscode';
import { isDeepStrictEqual } from 'util';
import { codemossConfigPath, isRecord, jsonObject } from './codemossJsonStore.ts';
import { ConfigError, readSnapshot, commitConfig, type ConfigChange } from './configTransaction.ts';
import { planClaudeSettingsSync } from './claudeSettingsSync.ts';
import { CodexSettingsStore } from './CodexSettingsStore.ts';
import { BackupError } from './providerBackupCodec.ts';
import { planExport, planImport } from './providerBackupPlan.ts';
import { ccSwitchRows } from './ccSwitchRows.ts';
import {
  CLAUDE_CLI, CLAUDE_LOCAL, CODEX_CLI, changeSection, migrateProviders, orderedIds, validProviderId,
  type Provider, type ProviderChange, type ProviderKind, type ProviderSection,
} from './providerChanges.ts';

export function readSection(value: unknown): ProviderSection {
  const section = value === undefined ? {} : value;
  if (!isRecord(section) || (section.current !== undefined && typeof section.current !== 'string')
    || (section.providerOrder !== undefined && (!Array.isArray(section.providerOrder)
      || !section.providerOrder.every(validProviderId)))
    || (section.localConfigAuthorized !== undefined && typeof section.localConfigAuthorized !== 'boolean')) {
    throw new ConfigError('Invalid provider section in config.json.');
  }
  const local = section.ccguiLocalPreferences;
  if (local !== undefined && (!isRecord(local) || !validProviderId(local.id)
    || !Array.isArray(local.fields) || !local.fields.every(key => typeof key === 'string'))) {
    throw new ConfigError('Invalid local provider preferences in config.json.');
  }
  const entries = section.providers === undefined ? {} : section.providers;
  if (!isRecord(entries)) throw new ConfigError('Invalid providers in config.json.');
  const providers: Record<string, Provider> = {};
  for (const [id, provider] of Object.entries(entries)) {
    if (!validProviderId(id) || !isRecord(provider)) throw new ConfigError('Invalid provider in config.json.');
    providers[id] = provider;
  }
  return { ...section, providers, current: section.current ?? '' };
}

function activeProvider(section: ProviderSection): Provider | null {
  if (!validProviderId(section.current)) return null;
  const entry = section.providers[section.current];
  return entry ? { ...entry, id: section.current } : null;
}

function providerList(section: ProviderSection) {
  return orderedIds(section).map(id => ({ ...section.providers[id], id, isActive: id === section.current }));
}

/** Backups operate on the same disk records as session suppliers. Reading
 * legacy VS globalState here could silently grant local CLI authorization. */
export function savedProviderSection(kind: ProviderKind) {
  const before = readSnapshot(codemossConfigPath('config.json'));
  const original = before.content === undefined ? { version: 2 } : jsonObject(before.content, 'config.json');
  const raw = original[kind];
  const section = readSection(raw);
  if (kind === 'claude' && isRecord(raw) && raw.current === undefined) {
    section.current = Object.keys(section.providers)[0] ?? '';
  }
  return { before, original, section };
}

function localPreferences(section: ProviderSection, previous: Provider | null): string[] {
  const local = section.ccguiLocalPreferences;
  return local && local.id === previous?.id ? local.fields : [];
}

function planClaudeFiles(section: ProviderSection, active: Provider | null, previous: Provider | null, directory?: string) {
  const { current, providers } = section;
  const dir = directory || process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude');
  if (!path.isAbsolute(dir)) throw new ConfigError('CLAUDE_CONFIG_DIR must be absolute.');
  const before = readSnapshot(path.join(dir, 'settings.json'));
  const settings = before.content === undefined ? {} : jsonObject(before.content, 'Claude settings.json');
  const target = active ?? (current ? { id: current } : null);
  // Older versions could leave the settings marker out of step with the shared activation ID.
  const marker = settings.codemossProviderId;
  const owner = !active && validProviderId(marker) && marker !== previous?.id && providers[marker]
    ? { ...providers[marker], id: marker }
    : previous;
  const decision = planClaudeSettingsSync(settings, target, owner, localPreferences(section, owner));
  if (decision.action === 'skip') {
    if (active) throw new ConfigError('Empty Claude provider settings. Check the provider credentials and endpoint.');
    return { changes: [{ before, content: before.content }], preserved: [] };
  }
  const content = JSON.stringify(decision.nextSettings, null, 2);
  return { changes: [{ before, content }], preserved: decision.preserved ?? [] };
}

export class ProviderStore {
  private readonly context: vscode.ExtensionContext;
  readonly codexSettings = new CodexSettingsStore();

  constructor(context: vscode.ExtensionContext) {
    this.context = context;
  }

  getClaudeProviders(): Provider[] {
    const { claude } = this.readSharedConfig().config;
    return [
      {
        id: CLAUDE_LOCAL, name: 'Local Settings (settings.json)', isActive: claude.current === CLAUDE_LOCAL,
        isBuiltin: true, isLocalProvider: true,
      },
      {
        id: CLAUDE_CLI, name: 'CLI Login', isActive: claude.current === CLAUDE_CLI,
        isBuiltin: true, isCliLoginProvider: true,
      },
      ...providerList(claude),
    ];
  }

  getActiveClaudeProvider() {
    return this.getClaudeProviders().find(provider => provider.isActive) ?? null;
  }

  getCodexProviders(): Provider[] {
    const { codex } = this.readSharedConfig().config;
    return [
      {
        id: CODEX_CLI, name: 'Codex CLI Login', isCodexCliLoginProvider: true,
        isActive: codex.current === CODEX_CLI && codex.localConfigAuthorized === true,
      },
      ...providerList(codex),
    ];
  }

  getActiveCodexProvider() {
    return this.getCodexProviders().find(provider => provider.isActive) ?? null;
  }

  isCodexLocalConfigAuthorized(): boolean {
    try {
      return this.readSharedConfig().config.codex.localConfigAuthorized === true;
    } catch {
      // A broken profile can never authorize a local config scan.
      return false;
    }
  }

  async previewDatabase(bytes: Buffer) {
    return this.previewBackup('codex', await ccSwitchRows(bytes, this.context.extensionPath), true);
  }

  exportBackup(kind: ProviderKind) {
    const { before, section } = savedProviderSection(kind);
    return { before, ...planExport(kind, section, this.codexSettings) };
  }

  previewBackup(kind: ProviderKind, entries: unknown, ccSwitch = false) {
    const { before, original, section } = savedProviderSection(kind);
    const rows = planImport(kind, section, this.codexSettings, entries, ccSwitch);
    // The validated payload never returns to the Webview. A selection carries
    // only indices, and every config write remains guarded by the old version.
    function commit(indices: unknown) {
      if (!Array.isArray(indices) || !indices.length || new Set(indices).size !== indices.length) {
        throw new BackupError();
      }
      const next = { ...section.providers };
      for (const index of indices) {
        if (typeof index !== 'number' || !Number.isSafeInteger(index)) throw new BackupError();
        const provider = rows[index]?.provider;
        if (!provider) throw new BackupError();
        let id = randomUUID();
        while (id in next || section.current === id) id = randomUUID();
        next[id] = { ...provider, id, createdAt: Date.now() };
      }
      const result = { ...original, [kind]: { ...section, providers: next } };
      commitConfig([{ before, content: JSON.stringify(result, null, 2) }]);
      return indices.length;
    }
    return { before, commit, rows: rows.map(({ name, status }) => ({ name: name.slice(0, 128), status })) };
  }

  apply(kind: ProviderKind, change: ProviderChange): void {
    const { before, config } = this.readSharedConfig();
    this.commitSection(kind, change, { before, original: config, section: config[kind] });
  }

  /** The preview edits the same unmigrated profile used by session routing.
   * A save must never import historical globalState or grant CLI authorization. */
  applySaved(kind: ProviderKind, change: ProviderChange, source: ReturnType<typeof savedProviderSection>, directory: string) {
    this.commitSection(kind, change, source, directory);
  }

  private commitSection(kind: ProviderKind, change: ProviderChange,
    { before, original, section }: ReturnType<typeof savedProviderSection>, directory?: string) {
    const previous = activeProvider(section);
    const oldId = section.current;
    changeSection(kind, section, change);
    const active = activeProvider(section);
    if ((change.action === 'add' || change.action === 'update') && change.id !== section.current) {
      const provider = section.providers[change.id];
      if (kind === 'codex') this.codexSettings.validate(provider);
      else if (!isRecord(provider.settingsConfig)) throw new ConfigError('Invalid Claude provider settings.');
    }
    const changes: ConfigChange[] = [];
    if (change.action === 'switch' || oldId !== section.current || !isDeepStrictEqual(active, previous)) {
      const planned = kind === 'codex'
        ? this.codexSettings.plan(active, previous, localPreferences(section, previous))
        : planClaudeFiles(section, active, previous, directory);
      changes.push(...planned.changes);
      if (active && planned.preserved.length) {
        section.ccguiLocalPreferences = { id: section.current, fields: planned.preserved };
      } else {
        delete section.ccguiLocalPreferences;
      }
    }
    changes.push({ before, content: JSON.stringify({ ...original, [kind]: section }, null, 2) });
    commitConfig(changes);
  }

  private readSharedConfig() {
    const before = readSnapshot(codemossConfigPath('config.json'));
    const parsed = before.content === undefined ? {} : jsonObject(before.content, 'config.json');
    const claude = readSection(parsed.claude);
    const codex = readSection(parsed.codex);
    const state = this.context.globalState;
    migrateProviders(claude, state.get<unknown[]>('ccg.providers') ?? []);
    const migrateCodex = !codex.current && !codex.providerOrder && !Object.keys(codex.providers).length;
    if (migrateCodex) {
      migrateProviders(codex, state.get<unknown[]>('ccg.codex_providers') ?? [], state.get<string>('ccg.codex_current_provider_id'));
      codex.localConfigAuthorized ??= state.get<boolean>('ccg.codex_local_config_authorized') ?? false;
    }
    return { before, config: { version: 2, ...parsed, claude, codex } };
  }
}
