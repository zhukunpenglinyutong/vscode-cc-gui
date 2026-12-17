import { managedSupplierRevision, nativeSupplierRevision } from '../../../ai-bridge/config/supplier-revision.js';
import { join } from 'path';
import { isDeepStrictEqual } from 'util';
import { checkedProviderToml, codexConfigDirectory } from './CodexSettingsStore';
import { claudeConfigDirectory } from './claudeConfigDirectory';
import { isRecord, jsonObject } from './codemossJsonStore';
import { readSnapshot } from './configTransaction';
import { CLAUDE_CLI, CLAUDE_LOCAL, CODEX_CLI, orderedIds, type Provider, type ProviderKind } from './providerChanges';
import { savedProviderSection } from './ProviderStore';

const reserved = new Set(['__session_supplier_unavailable__', '__disabled__']);
const native = new Set([CLAUDE_LOCAL, CLAUDE_CLI, CODEX_CLI]);
const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';

function validClaude(entry: Provider) {
  const settings = entry.settingsConfig;
  if (!isRecord(settings) || !isRecord(settings.env)) return false;
  const env = settings.env;
  // A supplier is not a launch profile. Never let it redirect home, binaries,
  // permission IPC or the shared settings files through its child environment.
  if (settings.apiKeyHelper || Object.keys(env).some(key =>
    /^(PATH|HOME|USERPROFILE|CODEX_HOME|CLAUDE_CONFIG_DIR|CLAUDE_PERMISSION_DIR|NODE_.*|CLAUDE_CODE_PATH|LD_.*|DYLD_.*|BASH_ENV|ENV|GIT_.*|SHELL)$/i.test(key))) return false;
  return !!(text(env.ANTHROPIC_AUTH_TOKEN) || text(env.ANTHROPIC_API_KEY))
    || ['BEDROCK','VERTEX','FOUNDRY'].some(name => /^(1|true)$/i.test(text(env['CLAUDE_CODE_USE_' + name])));
}

function safeTable(value: unknown): value is Provider {
  return isRecord(value) && !('env_http_headers' in value || 'auth' in value);
}

// A globally active #2099 fragment can depend on the rest of its native
// table. Validate the merged route and bind both files before dispatch.
function nativeCodexRoute(supplierId: string, config: Provider, id: string, table: unknown) {
  const root = codexConfigDirectory();
  const version = nativeSupplierRevision('codex', supplierId, root);
  const snapshot = readSnapshot(join(root, 'config.toml'));
  if (!snapshot.content) return false;
  const native = checkedProviderToml(snapshot.content);
  if (!isRecord(native) || (native.model_provider ?? 'openai') !== id
    || config.openai_base_url !== native.openai_base_url) return false;
  const actual = isRecord(native.model_providers) ? native.model_providers[id] : undefined;
  if (actual === undefined) return id === 'openai' && table === undefined ? version : false;
  if (!safeTable(actual) || 'env_key' in actual) return false;
  if (isRecord(table) && Object.entries(table).some(([key, value]) => !isDeepStrictEqual(actual[key], value))) return false;
  return version;
}

function codexRoute(entry: Provider, activeId: string | undefined) {
  try {
    if (typeof entry.configToml !== 'string' || (entry.authJson != null && typeof entry.authJson !== 'string')) return false;
    const config = checkedProviderToml(entry.configToml);
    if (!isRecord(config) || ['mcp_servers','skills','hooks','notify'].some(key => key in config)) return false;
    const id = config.model_provider ?? 'openai';
    if (typeof id !== 'string' || !id.trim() || id in Object.prototype) return false;
    const auth = jsonObject(text(entry.authJson) || '{}', 'Codex supplier');
    if (auth.OPENAI_API_KEY != null && !text(auth.OPENAI_API_KEY)) return false;
    const table = isRecord(config.model_providers) ? config.model_providers[id] : undefined;
    if (table !== undefined && !safeTable(table)) return false;
    if ((table !== undefined || id === 'openai') && text(auth.OPENAI_API_KEY)) return true;
    if (!activeId || !entry.configToml.trim()) return false;
    return nativeCodexRoute(activeId, config, id, table);
  } catch {
    // TOML diagnostics include the source. An invalid row stays disabled.
    return false;
  }
}

/** Read the exact, unmigrated record that the external daemon can resolve.
 * A legacy record in VS globalState alone is not authority to route credentials. */
export function supplierCatalog(provider: ProviderKind, route?: { selected?: string }) {
  const { before:snapshot, section } = savedProviderSection(provider);
  const claude = provider === 'claude';
  const defaults = claude ? [CLAUDE_LOCAL, CLAUDE_CLI] : [CODEX_CLI];
  const { current } = section;
  let nativeVersion: string | undefined;
  // Catalog calls can be frequent. Validate only the requested route for
  // runtime traffic, especially when hundreds of imported TOMLs are present.
  const selected = route?.selected || current;
  const ids = route ? (Object.prototype.hasOwnProperty.call(section.providers,selected) ? [selected] : []) : orderedIds(section);
  const suppliers = [...defaults, ...ids.filter(id => !native.has(id) && !reserved.has(id))].map(id => {
    const entry = section.providers[id];
    if (native.has(id)) return { id, name:id, available:current === id && (claude || section.localConfigAuthorized === true) };
    const result = claude ? validClaude(entry) : codexRoute(entry, current === id ? id : undefined);
    if (typeof result === 'string') nativeVersion = result;
    return { id, name:text(entry.name) || id, available:!!result };
  });
  const local = !route && suppliers.find(item => item.available && native.has(item.id));
  if (local) nativeVersion = nativeSupplierRevision(provider,local.id,
    claude ? claudeConfigDirectory() : codexConfigDirectory());
  return { provider, current, suppliers, version:snapshot.version, nativeVersion, entries:section.providers };
}

export type SupplierRoute = { supplierId?: string; supplierRevision?: string };

export function checkedRoute(catalog: ReturnType<typeof supplierCatalog>, supplierId: string): SupplierRoute {
  const unconfigured = !supplierId && !catalog.current && !Object.keys(catalog.entries).length;
  if (!unconfigured && !catalog.suppliers.some(item => item.id === supplierId && item.available)) throw new Error('supplier_unavailable');
  if (native.has(supplierId) || unconfigured) {
    const root = catalog.provider === 'claude' ? claudeConfigDirectory() : codexConfigDirectory();
    const supplierRevision = nativeSupplierRevision(catalog.provider,supplierId,root);
    return { supplierId:supplierId || undefined, supplierRevision };
  }
  const nativeVersion = supplierId === catalog.current ? catalog.nativeVersion : undefined;
  return { supplierId, supplierRevision:managedSupplierRevision(supplierId,catalog.entries[supplierId],nativeVersion) };
}

function modelCatalog(settings: Provider, env: Provider) {
  const picker = isRecord(settings.modelPicker) ? settings.modelPicker : {};
  const models = new Map<string,{id:string; label:string; supports1MContext:boolean}>();
  const base = (name: string) => name.replace(/\[1m\]$/i, '');
  for (const option of Array.isArray(picker.options) ? picker.options : []) {
    if (!isRecord(option)) continue;
    const raw = text(option.model);
    const id = base(raw);
    if (!id || /[\s\x00-\x1F]/.test(id)) continue;
    const entry = models.get(id) ?? { id, label:text(option.label) || id, supports1MContext:false };
    if (raw !== id) entry.supports1MContext = true;
    models.set(id, entry);
  }
  const defaultId = base(text(settings.model) || text(env.ANTHROPIC_MODEL) || text(env.ANTHROPIC_DEFAULT_SONNET_MODEL));
  return { models:[...models.values()], defaultModel:models.get(defaultId)?.id ?? models.values().next().value?.id ?? null,
    replaceBuiltInOptions:picker.replaceBuiltInOptions === true && models.size > 0 };
}

export function claudeDisplay(catalog: ReturnType<typeof supplierCatalog>, id: string) {
  if (!catalog.suppliers.some(row => row.id === id && row.available)) return {};
  const settings = native.has(id)
    ? jsonObject(readSnapshot(join(claudeConfigDirectory(), 'settings.json')).content ?? '{}', 'Claude settings.json')
    : catalog.entries[id]?.settingsConfig;
  if (!isRecord(settings)) return {};
  const env = isRecord(settings.env) ? settings.env : {};
  const modelMappingEnv = Object.fromEntries(Object.entries(env).filter(([key, value]) =>
    /^ANTHROPIC_(MODEL|DEFAULT_(FABLE|HAIKU|SONNET|OPUS)_MODEL(_NAME)?)$/.test(key) && typeof value === 'string'));
  return { modelMappingEnv, modelCatalog:modelCatalog(settings,env),
    thinkingEnabled: settings.alwaysThinkingEnabled !== false };
}
