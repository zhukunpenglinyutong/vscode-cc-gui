import { randomUUID } from 'crypto';
import { isRecord, jsonObject } from './codemossJsonStore';
import { checkedProviderToml } from './CodexSettingsStore';
import { editableCodexRoute } from './codexProviderToml';
import {
  CLAUDE_CLI, CLAUDE_LOCAL, CODEX_CLI, orderedIds, validProviderId,
  type ProviderChange, type Provider, type ProviderKind, type ProviderSection,
} from './providerChanges';

export class EditorError extends Error {}

function requireField(value: unknown): asserts value {
  if (!value) throw new EditorError('invalid');
}

function field(value: unknown, max = 128) {
  requireField(typeof value === 'string' && value.length <= max && !/[\x00-\x1f\x7f]/.test(value));
  return value.trim();
}

function url(value: unknown) {
  const endpoint = field(value, 1024);
  if (endpoint) {
    requireField(URL.canParse(endpoint) && /^https?:\/\//.test(endpoint));
    const parsed = new URL(endpoint);
    requireField(!parsed.username && !parsed.password && !parsed.search && !parsed.hash &&
      !/[\\\s?#]/.test(endpoint) && (parsed.protocol === 'https:' ||
        parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)));
  }
  return endpoint;
}

function claudeFields(item: Provider) {
  const config = item.settingsConfig ?? {};
  requireField(isRecord(config) && !config.apiKeyHelper);
  const env = config.env ?? {};
  requireField(isRecord(env) && !env.ANTHROPIC_API_URL && !env.CLAUDE_CODE_OAUTH_TOKEN && !env.ANTHROPIC_CUSTOM_HEADERS &&
    !Object.keys(env).some(k => /^(CLAUDE_CODE_USE_|AWS_|GOOGLE_|AZURE_|ANTHROPIC_.*(?:HEADER|CREDENTIAL))/.test(k)));
  requireField(!env.ANTHROPIC_API_KEY || !env.ANTHROPIC_AUTH_TOKEN);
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
  const source = item.configToml ?? 'model_provider = "openai"\n';
  requireField(typeof source === 'string');
  const config = checkedProviderToml(source);
  requireField(isRecord(config) && !config.mcp_servers && !config.skills && !config.notify && !config.hooks);
  const id = config.model_provider ?? 'openai';
  requireField(validProviderId(id));
  const table = isRecord(config.model_providers) && config.model_providers[id];
  if (table) {
    requireField(isRecord(table) && !config.openai_base_url &&
      !['auth', 'env_http_headers', 'http_headers', 'experimental_bearer_token', 'query_params', 'env_key'].some(k => k in table));
  }
  const route = editableCodexRoute(source);
  const authJson = item.authJson ?? '{}';
  requireField(typeof authJson === 'string');
  const credentials = jsonObject(authJson || '{}', 'Codex provider');
  requireField(!credentials.tokens && !credentials.auth_mode &&
    (!credentials.OPENAI_API_KEY || typeof credentials.OPENAI_API_KEY === 'string' && credentials.OPENAI_API_KEY.trim()));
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
    const name = typeof provider.name === 'string' ? provider.name.slice(0, 128) : id;
    try {
      // Explicit projection. No auth.json, TOML, settings objects or arbitrary env.
      const { model, endpoint, auth } = fields(engine, provider);
      return { ...row, name, details: { name, model, endpoint, auth, remark: field(provider.remark ?? '', 512) } };
    } catch {
      // Non-portable/complex routes remain visible for sorting and removal.
      return { ...row, name };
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
  const prior = fields(engine, section.providers[id] ?? {});
  const name = field(details.name);
  const remark = field(details.remark, 512);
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
      const provider = { name, remark, ...prior.patch(model, endpoint, auth, key?.trim()) };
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
  const target = managed ? field(managed.name ?? id) : id;
  if (action === 'delete' && section.current === id) throw new EditorError('active');
  if (action === 'switch' && managed) {
    const route = fields(engine, managed);
    requireField(route.configured);
    return { target: target + '\n' + (route.endpoint || (engine === 'claude' ? 'api.anthropic.com' : 'api.openai.com')),
      needsKey: false, change: () => ({ action, id }) };
  }
  return { target, needsKey: false, change: () => ({ action, id }) };
}
