import { isRecord } from './codemossJsonStore.ts';
import { ConfigError } from './configTransaction.ts';
import { ProviderConflict } from './providerChanges.ts';

/** A provider must not redirect the chat process, its home or its permission channel. */
export function hasClaudeLaunchOverrides(env: Record<string, unknown>) {
  return Object.keys(env).some(key =>
    /^(PATH|HOME|USERPROFILE|CODEX_HOME|CLAUDE_CONFIG_DIR|CLAUDE_PERMISSION_DIR|NODE_.*|CLAUDE_CODE_PATH|LD_.*|DYLD_.*|BASH_ENV|ENV|GIT_.*|SHELL)$/i.test(key));
}

// An endpoint must never inherit another provider's credentials or authentication mode.
const ROUTING_ENV = [
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL', 'ANTHROPIC_API_URL',
  'CLAUDE_CODE_USE_BEDROCK', 'CCGUI_CLI_LOGIN_AUTHORIZED',
];
export const CLAUDE_MANAGED_ENV_KEYS = [
  ...ROUTING_ENV,
  'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_FABLE_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME', 'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME', 'ANTHROPIC_DEFAULT_FABLE_MODEL_NAME',
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
] as const;

/**
 * Provider-managed top-level fields copied from settingsConfig. Everything else
 * in settings.json (hooks, permissions, mcpServers, …) is user-owned.
 */
export const CLAUDE_PROVIDER_MANAGED_FIELDS = [
  'model',
  'alwaysThinkingEnabled',
  'ccSwitchProviderId',
  'maxContextLengthTokens',
  'temperature',
  'topP',
  'topK',
] as const;

const numericOptions = new Set([
  'API_TIMEOUT_MS', 'CLAUDE_CODE_AUTO_COMPACT_WINDOW',
  'CLAUDE_CODE_MAX_CONTEXT_TOKENS', 'CLAUDE_CODE_MAX_OUTPUT_TOKENS',
]);
const allowedEnv = new Set([...CLAUDE_MANAGED_ENV_KEYS, ...numericOptions, 'CLAUDE_CODE_EFFORT_LEVEL']);

// Backup files may store CLI preferences as JSON numbers or flags. Keep
// the original types in the backup and compare their CLI representation on detach.
function cliValue(key: string, value: unknown) {
  if (key === 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC') {
    if (value === true || value === 1) return '1';
    if (value === false || value === 0) return '0';
  }
  if (numericOptions.has(key) && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return value;
}

type Settings = Record<string, unknown>;

export type ClaudeSettingsSyncDecision =
  | { action: 'skip'; reason: string }
  | { action: 'write'; nextSettings: Settings; preserved?: string[] };

function environment(settings: Settings): Settings {
  if (settings.env === undefined) return {};
  if (!isRecord(settings.env)) throw new ConfigError('Invalid Claude settings environment.');
  return settings.env;
}

function removePrevious(
  settings: Settings, env: Settings, local: readonly string[], previous?: Settings | null,
): boolean {
  if (!previous || !previous.id || previous.id !== settings.codemossProviderId || !isRecord(previous.settingsConfig)) {
    return false;
  }
  for (const [key, written] of Object.entries(environment(previous.settingsConfig))) {
    if (!ROUTING_ENV.includes(key) && local.includes('env.' + key)) continue;
    if (allowedEnv.has(key) && env[key] === cliValue(key, written)) delete env[key];
  }
  for (const key of CLAUDE_PROVIDER_MANAGED_FIELDS) {
    if (!local.includes(key) && settings[key] === previous.settingsConfig[key]) delete settings[key];
  }
  delete settings.codemossProviderId;
  return true;
}

/** Detach only values still attributed to the previous provider. Never copy hooks or arbitrary env. */
export function planClaudeSettingsSync(
  currentSettings: Settings | null | undefined, active: Settings | null, previous?: Settings | null,
  local: readonly string[] = [],
): ClaudeSettingsSyncDecision {
  const settings = { ...currentSettings };
  const env = { ...environment(settings) };
  const detached = removePrevious(settings, env, local, previous);
  if (!active || active.id === '__local_settings_json__' || active.id === '__cli_login__' || active.id === '__disabled__') {
    if (active?.id === '__cli_login__' && (env.ANTHROPIC_BASE_URL || env.ANTHROPIC_API_URL)) {
      throw new ProviderConflict('Write conflict in Claude endpoint. Check settings.json before using CLI login.');
    }
    if (!detached) return { action: 'skip', reason: 'sync-exempt-mode' };
    return { action: 'write', nextSettings: { ...settings, env } };
  }
  const config = isRecord(active.settingsConfig) ? active.settingsConfig : {};
  const incoming = environment(config);
  const hasRouting = ROUTING_ENV.some(key => {
    const value = incoming[key];
    return key !== 'CCGUI_CLI_LOGIN_AUTHORIZED' && typeof value === 'string' && value.trim();
  });
  if (!hasRouting) return { action: 'skip', reason: 'empty-env-payload' };
  // Host-owned credentials must stay with their original endpoint. In particular
  // an explicit API key does not suppress arbitrary CLI request headers.
  const externalAuth = ROUTING_ENV.some(key => key in env)
    || Object.entries(env).some(([key,value]) =>
      /^(ANTHROPIC_CUSTOM_HEADERS|CLAUDE_CODE_OAUTH_TOKEN)$/i.test(key) && value !== '')
    || env.CLAUDE_CODE_USE_VERTEX || env.CLAUDE_CODE_USE_FOUNDRY
    || settings.apiKeyHelper;
  if (externalAuth) {
    throw new ProviderConflict('Write conflict in settings.json. Check local Claude credentials and endpoints before switching providers.');
  }
  const preserved: string[] = [];
  for (const [key, option] of Object.entries(incoming)) {
    if (!allowedEnv.has(key) || key === 'CCGUI_CLI_LOGIN_AUTHORIZED') continue;
    const value = cliValue(key, option);
    if (typeof value !== 'string') throw new ConfigError('Claude environment values must be strings.');
    if (key in env) preserved.push('env.' + key);
    else if (value.trim()) env[key] = value;
  }
  for (const key of CLAUDE_PROVIDER_MANAGED_FIELDS) {
    if (!(key in config)) continue;
    if (key in settings) preserved.push(key);
    else if (config[key] != null) settings[key] = config[key];
  }
  return { action: 'write', nextSettings: { ...settings, env, codemossProviderId: active.id }, preserved };
}
