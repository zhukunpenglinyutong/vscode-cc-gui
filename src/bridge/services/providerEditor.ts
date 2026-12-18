import { randomUUID } from 'crypto';
import { isRecord, jsonObject } from './codemossJsonStore';
import { checkedProviderToml } from './CodexSettingsStore';
import { editableCodexRoute, hasAmbiguousCodexRoute, hasCodexTools } from './codexProviderToml';
import { hasClaudeLaunchOverrides } from './claudeSettingsSync';
import { ConfigError } from './configTransaction';
import {
  CLAUDE_CLI, CLAUDE_LOCAL, CODEX_CLI, orderedIds, validProviderId,
  type ProviderChange, type Provider, type ProviderKind, type ProviderSection,
} from './providerChanges';

type ProfileIssue = 'externalAuth' | 'extraSettings' | 'invalidEndpoint' | 'invalidProfile' | 'invalidRoute' | 'launchSettings';

export class EditorError extends Error {
  constructor(status: 'invalid' | 'active' | 'changed' | 'cancelled', readonly issue?: ProfileIssue) {
    super(status);
  }
}

function requireField(value: unknown, issue?: ProfileIssue): asserts value {
  if (!value) throw new EditorError('invalid', issue);
}

function fits(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
}

function field(value: unknown, max = 128, issue?: ProfileIssue) {
  requireField(fits(value, max), issue);
  return value.trim();
}

function displayName(provider: Provider, id: string) {
  const raw = typeof provider.name === 'string' && provider.name.trim() ? provider.name : id;
  const name = raw.replace(/[\x00-\x1f\x7f]/g, ' ').trim();
  return name.length > 128 ? name.slice(0, 127) + '…' : name;
}

function url(value: unknown) {
  const endpoint = field(value, 1024, 'invalidEndpoint');
  if (endpoint) {
    requireField(URL.canParse(endpoint) && /^https?:\/\//.test(endpoint), 'invalidEndpoint');
    const parsed = new URL(endpoint);
    requireField(!parsed.username && !parsed.password && !parsed.search && !parsed.hash &&
      !/[\\\s?#]/.test(endpoint) && (parsed.protocol === 'https:' ||
        parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)), 'invalidEndpoint');
  }
  return endpoint;
}

function claudeFields(item: Provider) {
  const config = item.settingsConfig ?? {};
  requireField(isRecord(config));
  requireField(!config.apiKeyHelper, 'externalAuth');
  const env = config.env ?? {};
  requireField(isRecord(env));
  requireField(!hasClaudeLaunchOverrides(env), 'launchSettings');
  requireField(!env.ANTHROPIC_API_URL &&
    !Object.keys(env).some(k => /^(CLAUDE_CODE_(?:USE_|OAUTH_)|AWS_|GOOGLE_|AZURE_|ANTHROPIC_.*(?:HEADER|CREDENTIAL))/i.test(k)), 'externalAuth');
  requireField(!env.ANTHROPIC_API_KEY || !env.ANTHROPIC_AUTH_TOKEN, 'externalAuth');
  for (const key of [env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN]) {
    if (key != null) requireField(typeof key === 'string' && (!key || key.trim()));
  }
  return {
    model: field(env.ANTHROPIC_MODEL ?? config.model ?? '', 256),
    endpoint: url(env.ANTHROPIC_BASE_URL ?? ''),
    auth: env.ANTHROPIC_API_KEY ? 'key' : 'token',
    configured: !!(env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY),
    patch(model: string, endpoint: string, auth: string, key?: string) {
      const next = { ...env };
      if (key) {
        delete next.ANTHROPIC_API_KEY;
        delete next.ANTHROPIC_AUTH_TOKEN;
        next[auth === 'key' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN'] = key;
      }
      if (endpoint) next.ANTHROPIC_BASE_URL = endpoint;
      else delete next.ANTHROPIC_BASE_URL;
      const settingsConfig: Provider = { ...config, env: next };
      if (model !== this.model) {
        if (model) next.ANTHROPIC_MODEL = model;
        else delete next.ANTHROPIC_MODEL;
        if ('model' in config) {
          if (model) settingsConfig.model = model;
          else delete settingsConfig.model;
        }
      }
      return { settingsConfig };
    },
  };
}

function codexFields(item: Provider) {
  const source = item.configToml;
  requireField(typeof source === 'string' && source.trim(), 'invalidRoute');
  const config = checkedProviderToml(source);
  requireField(isRecord(config));
  requireField(!hasCodexTools(config), 'extraSettings');
  const id = config.model_provider ?? 'openai';
  requireField(validProviderId(id) && !hasAmbiguousCodexRoute(config), 'invalidRoute');
  const table = isRecord(config.model_providers) && config.model_providers[id];
  if (table) {
    requireField(isRecord(table) && !config.openai_base_url, 'invalidRoute');
    requireField(!['auth', 'env_http_headers', 'http_headers', 'experimental_bearer_token', 'query_params', 'env_key']
      .some(k => k in table), 'externalAuth');
  }
  let route: ReturnType<typeof editableCodexRoute>;
  try { route = editableCodexRoute(source); }
  catch (error) {
    if (error instanceof ConfigError) throw new EditorError('invalid', 'invalidRoute');
    throw error;
  }
  const authJson = item.authJson ?? '{}';
  requireField(typeof authJson === 'string');
  const credentials = jsonObject(authJson || '{}', 'Codex provider');
  // Codex can explicitly mark an ordinary API key. Never reuse a mixed login at a new endpoint.
  requireField((credentials.auth_mode == null || credentials.auth_mode === 'apikey') &&
    !['tokens', 'personal_access_token', 'agent_identity', 'bedrock_api_key', 'bedrock_access_keys']
      .some(key => credentials[key] != null), 'externalAuth');
  requireField(credentials.OPENAI_API_KEY == null || typeof credentials.OPENAI_API_KEY === 'string' &&
    (!credentials.OPENAI_API_KEY || credentials.OPENAI_API_KEY.trim()));
  return {
    model: field(route.model, 256), endpoint: url(route.endpoint), auth: 'key',
    configured: !!credentials.OPENAI_API_KEY,
    patch(model: string, endpoint: string, _auth: string, key?: string) {
      requireField(!table || endpoint);
      return {
        configToml: route.update(model, endpoint),
        ...(key && { authJson: JSON.stringify({ ...credentials, OPENAI_API_KEY: key }) }),
      };
    },
  };
}

const fields = (engine: ProviderKind, item: Provider) => engine === 'claude' ? claudeFields(item) : codexFields(item);
const builtin = (engine: ProviderKind) => engine === 'claude' ? [CLAUDE_LOCAL, CLAUDE_CLI] : [CODEX_CLI];

export function editorRows(engine: ProviderKind, section: ProviderSection) {
  return [...builtin(engine), ...orderedIds(section)].map(id => {
    const active = section.current === id && (id !== CODEX_CLI || section.localConfigAuthorized === true);
    const row = { id, active };
    const provider = section.providers[id];
    if (!provider) return { ...row, name: id, native: true };
    requireField(![CLAUDE_LOCAL, CLAUDE_CLI, CODEX_CLI, '__disabled__', '__session_supplier_unavailable__'].includes(id));
    const name = displayName(provider, id);
    try {
      const { model, endpoint, auth, configured: canSwitch } = fields(engine, provider);
      // A note that cannot round-trip through a single-line editor stays on disk.
      const note = provider.remark ?? '';
      const remark = fits(note, 512) ? note.trim() : null;
      return { ...row, name, canSwitch, details: { name, model, endpoint, auth, remark } };
    } catch (error) {
      // Only pass fixed reason codes. Parser diagnostics may contain credentials.
      const issue = error instanceof EditorError && error.issue ? error.issue : 'invalidProfile';
      return { ...row, name, canSwitch:false, issue };
    }
  });
}

interface Plan {
  target: string;
  needsKey: boolean;
  change: (key?: string) => ProviderChange;
}

function edit(engine: ProviderKind, section: ProviderSection, data: Provider): Plan {
  const { action, details } = data;
  const id = action === 'add' ? randomUUID() : data.id;
  requireField(validProviderId(id) && isRecord(details) && (action === 'add' || action === 'update' && section.providers[id]));
  const existing = section.providers[id];
  const prior = fields(engine, existing ?? (engine === 'codex' ? { configToml:'model_provider = "openai"\n' } : {}));
  const name = field(details.name);
  const keepName = existing && name === displayName(existing, id);
  const keepRemark = existing && details.remark === null && !fits(existing.remark ?? '', 512);
  const remark = keepRemark ? undefined : field(details.remark, 512);
  const model = field(details.model, 256);
  const endpoint = url(details.endpoint);
  const auth = details.auth;
  requireField(name && (auth === 'key' || engine === 'claude' && auth === 'token') && !/\s/.test(model));
  const needsKey = !prior.configured || data.rotate === true || prior.endpoint !== endpoint || prior.auth !== auth;
  return {
    target: name + '\n' + (endpoint || (engine === 'claude' ? 'api.anthropic.com' : 'api.openai.com')),
    needsKey,
    change(key) {
      if (needsKey) requireField(field(key, 16384));
      const provider = { ...(!keepName && { name }), ...(!keepRemark && { remark }), ...prior.patch(model, endpoint, auth, key?.trim()) };
      return { action, id, provider };
    },
  };
}

export function providerPlan(engine: ProviderKind, section: ProviderSection, data: Provider): Plan {
  const { action, id, ids } = data;
  if (action === 'add' || action === 'update') return edit(engine, section, data);
  if (action === 'sort') {
    requireField(Array.isArray(ids) && ids.length === Object.keys(section.providers).length &&
      new Set(ids).size === ids.length && ids.every(k => validProviderId(k) && section.providers[k]));
    return { target: '', needsKey: false, change: () => ({ action, ids }) };
  }
  requireField(validProviderId(id));
  const managed = section.providers[id];
  const special = builtin(engine).includes(id);
  if (action === 'revoke') {
    requireField(special && section.current === id);
    return { target: id, needsKey: false, change: () => ({ action: 'revoke', fallbackId: null }) };
  }
  requireField((action === 'delete' && managed || action === 'switch' && (managed || special)) && !(managed && special));
  const target = managed ? displayName(managed, id) : id;
  if (action === 'delete' && section.current === id) throw new EditorError('active');
  if (action === 'switch' && managed) {
    const route = fields(engine, managed);
    requireField(route.configured);
    return { target: target + '\n' + (route.endpoint || (engine === 'claude' ? 'api.anthropic.com' : 'api.openai.com')),
      needsKey: false, change: () => ({ action, id }) };
  }
  return { target, needsKey: false, change: () => ({ action, id }) };
}
