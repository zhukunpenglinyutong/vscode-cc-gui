import * as path from 'path';
import { homedir } from 'os';
import { isDeepStrictEqual } from 'util';
import { isRecord, jsonObject } from './codemossJsonStore.ts';
import { ConfigError, commitConfig, readSnapshot, type ConfigChange } from './configTransaction.ts';
import { mergeCodexToml } from './codexProviderToml.ts';
import { ProviderConflict } from './providerChanges.ts';
import { getStaticTOMLValue, parseTOML, traverseNodes } from 'toml-eslint-parser';
import { BackupError, backupObject, boundedTree } from './providerBackupCodec.ts';

type Provider = Record<string, unknown>;
const AUTH_KEYS = ['OPENAI_API_KEY', 'tokens', 'last_refresh', 'auth_mode'] as const;

function authFields(value: unknown, role: 'previous' | 'next' = 'next'): Provider {
  if (value === undefined || value === '') return {};
  if (typeof value !== 'string') throw new ConfigError('Invalid provider auth.json.');
  if (!value.trim()) return {};
  const fields = jsonObject(value, 'provider auth.json');
  const key = fields.OPENAI_API_KEY;
  // An incomplete import owns no local credentials, even when marked active.
  if (role === 'previous' && (key == null || key === '') && fields.tokens == null) return {};
  if (key != null && (typeof key !== 'string' || !key.trim())) throw new ConfigError('Invalid Codex API key.');
  if (fields.tokens != null && (!isRecord(fields.tokens) || typeof fields.tokens.access_token !== 'string' || !fields.tokens.access_token.trim())) {
    throw new ConfigError('Invalid Codex tokens.');
  }
  if (!key && !fields.tokens) throw new ConfigError('Missing Codex credentials in auth.json.');
  return fields;
}

function mergeAuth(source: string | undefined, next: Provider, previous: Provider | null, switching: boolean): string | undefined {
  const before = source === undefined ? {} : jsonObject(source, 'auth.json');
  const merged = { ...before };
  const old = authFields(previous?.authJson, 'previous');
  for (const key of AUTH_KEYS) {
    const owned = old[key] !== undefined && isDeepStrictEqual(before[key], old[key]);
    // Preserve local OAuth state alongside a new API key, but never overwrite it
    // or let an unmanaged API key follow the new route.
    const wouldMix = switching && (next[key] !== undefined || key === 'OPENAI_API_KEY');
    if (!owned && before[key] != null && (wouldMix || old[key] !== undefined)) {
      throw new ProviderConflict('Write conflict in auth.json. Check local Codex credentials before switching providers.');
    }
    if (next[key] !== undefined) merged[key] = next[key];
    else if (owned) delete merged[key];
  }
  return isDeepStrictEqual(merged, before) ? source : JSON.stringify(merged, null, 2);
}

function providerToml(provider: Provider | null): string {
  if (!provider) return '';
  if (typeof provider.configToml !== 'string' || !provider.configToml.trim()) {
    throw new ConfigError('Empty Codex provider config.toml. Check the provider settings.');
  }
  return provider.configToml;
}

export function codexConfigDirectory(): string {
  const dir = process.env.CODEX_HOME?.trim() || path.join(homedir(), '.codex');
  if (!path.isAbsolute(dir)) throw new ConfigError('CODEX_HOME must be absolute.');
  return dir;
}

export function checkedProviderToml(toml: string): unknown {
  return checkedProviderDocument(toml).configToml;
}

export function checkedProviderDocument(toml: string) {
  if (toml.length > 256 * 1024) throw new BackupError('tooLarge');
  try {
    const ast = parseTOML(toml, { tomlVersion: '1.0' });
    // getStaticTOMLValue builds ordinary dictionaries. Reject inherited keys
    // before resolving any table or dotted key in an untrusted document.
    traverseNodes(ast, {
      enterNode(node) {
        if (node.type === 'TOMLKey' && getStaticTOMLValue(node).some(key => key in Object.prototype)) {
          throw new BackupError();
        }
        if (node.type === 'TOMLValue' && node.kind === 'integer' && !Number.isSafeInteger(node.value)) {
          throw new BackupError();
        }
      },
      leaveNode() {},
    });
    const configToml = getStaticTOMLValue(ast);
    boundedTree(configToml);
    return { configToml, entries: ast.body[0].body };
  } catch {
    throw new BackupError();
  }
}

export class CodexSettingsStore {
  /** Portable fragments need not contain everything required to activate them.
   * Match the backup codec's distinction between absent auth and explicit {}. */
  backupSignature(provider: Provider) {
    const toml = provider.configToml ?? '';
    const auth = provider.authJson ?? '';
    if (typeof toml !== 'string' || typeof auth !== 'string') throw new BackupError();
    const authJson = auth.trim() ? backupObject(auth) : null;
    return { configToml: checkedProviderToml(toml), authJson };
  }

  plan(provider: Provider | null, previous: Provider | null, local: readonly string[] = []) {
    const config = readSnapshot(path.join(codexConfigDirectory(), 'config.toml'));
    const auth = readSnapshot(path.join(codexConfigDirectory(), 'auth.json'));
    const credentials = authFields(provider?.authJson);
    const next = mergeCodexToml(
      config.content ?? '', providerToml(provider), providerToml(previous), !!Object.keys(credentials).length, local,
    );
    const nextAuth = mergeAuth(auth.content, credentials, previous, !!provider);
    const changes: ConfigChange[] = [
      { before: config, content: next.content || (config.content === undefined ? undefined : '') },
      { before: auth, content: nextAuth },
    ];
    return { changes, preserved: next.preserved };
  }

  validate(provider: Provider): void {
    const credentials = authFields(provider.authJson);
    mergeCodexToml('', providerToml(provider), '', !!Object.keys(credentials).length);
  }

  applyProvider(provider: Provider | null): void {
    if (!provider || provider.id === '__codex_cli_login__') return;
    commitConfig(this.plan(provider, null).changes);
  }

  getCurrentConfig() {
    const configToml = readSnapshot(path.join(codexConfigDirectory(), 'config.toml')).content;
    const authJson = readSnapshot(path.join(codexConfigDirectory(), 'auth.json')).content;
    return {
      configToml: configToml ?? '', authJson: authJson ?? '',
      exists: { configToml: configToml !== undefined, authJson: authJson !== undefined },
    };
  }
}
