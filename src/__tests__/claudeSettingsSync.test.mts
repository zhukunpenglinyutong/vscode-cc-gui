import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { planClaudeSettingsSync } from '../bridge/services/claudeSettingsSync.ts';

function buildProvider(id: string, model: string) {
  return {
    id,
    name: `Test Provider ${id}`,
    isActive: true,
    settingsConfig: {
      model,
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-provider-key',
        ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      },
    },
  };
}

const MINIMAX = {
  id: 'minimax',
  isActive: false,
  settingsConfig: {
    env: {
      ANTHROPIC_BASE_URL: 'https://api.minimaxi.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'mm-token',
      API_TIMEOUT_MS: '3000000',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'MiniMax-M3',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'MiniMax-M3',
    },
  },
};

const DEEPSEEK = {
  id: 'deepseek',
  isActive: true,
  settingsConfig: {
    env: {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'ds-token',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'deepseek-v4-pro[1m]',
    },
  },
};

describe('planClaudeSettingsSync', () => {
  it('skips local settings mode so user/cc-switch credentials stay intact', () => {
    const decision = planClaudeSettingsSync(
      { env: { ANTHROPIC_AUTH_TOKEN: 'keep-me' } },
      { id: '__local_settings_json__', isActive: true },
    );
    assert.deepEqual(decision, { action: 'skip', reason: 'sync-exempt-mode' });
  });

  it('skips CLI login mode without touching settings.json', () => {
    const decision = planClaudeSettingsSync(
      { env: { ANTHROPIC_AUTH_TOKEN: 'keep-me' } },
      { id: '__cli_login__', isActive: true },
    );
    assert.deepEqual(decision, { action: 'skip', reason: 'sync-exempt-mode' });
  });

  it('skips when no provider is active', () => {
    const decision = planClaudeSettingsSync(
      { env: { ANTHROPIC_AUTH_TOKEN: 'keep-me' } },
      null,
    );
    assert.deepEqual(decision, { action: 'skip', reason: 'sync-exempt-mode' });
  });

  it('skips managed providers that have an empty env payload', () => {
    const decision = planClaudeSettingsSync(
      { env: { ANTHROPIC_AUTH_TOKEN: 'keep-me' }, model: 'claude-opus-4-8' },
      { id: 'proxy-a', settingsConfig: { model: 'claude-opus-4-8' }, isActive: true },
    );
    assert.deepEqual(decision, { action: 'skip', reason: 'empty-env-payload' });
  });

  it('skips providers without settingsConfig as a graceful no-op', () => {
    const decision = planClaudeSettingsSync(undefined, { id: 'p1', isActive: true });
    assert.deepEqual(decision, { action: 'skip', reason: 'empty-env-payload' });
  });

  it('writes provider fields on a fresh install', () => {
    const decision = planClaudeSettingsSync(undefined, buildProvider('p1', 'claude-sonnet-4-6'));
    assert.equal(decision.action, 'write');
    if (decision.action !== 'write') return;
    assert.equal(decision.nextSettings.model, 'claude-sonnet-4-6');
    assert.equal(decision.nextSettings.env.ANTHROPIC_API_KEY, 'sk-ant-provider-key');
    assert.equal(decision.nextSettings.env.ANTHROPIC_BASE_URL, 'https://api.anthropic.com');
    assert.equal(decision.nextSettings.codemossProviderId, 'p1');
  });

  // Issue #16: switching MiniMax -> DeepSeek left MiniMax endpoint, token and
  // model mappings in settings.json, so requests kept going to MiniMax.
  it('switching providers replaces the previous provider endpoint, token and model mappings', () => {
    const current = {
      codemossProviderId: 'minimax',
      env: { ...MINIMAX.settingsConfig.env },
    };
    const decision = planClaudeSettingsSync(current, DEEPSEEK, MINIMAX);
    assert.equal(decision.action, 'write');
    if (decision.action !== 'write') return;
    assert.deepEqual(decision.nextSettings.env, DEEPSEEK.settingsConfig.env);
    assert.equal(decision.nextSettings.codemossProviderId, 'deepseek');
    // Input settings object must not be mutated.
    assert.equal(current.codemossProviderId, 'minimax');
    assert.equal(current.env.ANTHROPIC_BASE_URL, 'https://api.minimaxi.com/anthropic');
  });

  it('clears managed env keys the new provider does not set', () => {
    const env = { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'MiniMax-M3', ANTHROPIC_API_KEY: 'old-key' };
    const decision = planClaudeSettingsSync(
      { codemossProviderId: MINIMAX.id, env },
      DEEPSEEK,
      { id: MINIMAX.id, settingsConfig: { env } },
    );
    assert.equal(decision.action, 'write');
    if (decision.action !== 'write') return;
    assert.equal('ANTHROPIC_DEFAULT_HAIKU_MODEL' in decision.nextSettings.env, false);
    assert.equal('ANTHROPIC_API_KEY' in decision.nextSettings.env, false);
  });

  it('keeps user-owned env keys such as proxies', () => {
    const decision = planClaudeSettingsSync(
      { codemossProviderId: MINIMAX.id, env: { HTTPS_PROXY: 'http://127.0.0.1:7890', ...MINIMAX.settingsConfig.env } },
      DEEPSEEK,
      MINIMAX,
    );
    assert.equal(decision.action, 'write');
    if (decision.action !== 'write') return;
    assert.equal(decision.nextSettings.env.HTTPS_PROXY, 'http://127.0.0.1:7890');
    assert.equal(decision.nextSettings.env.ANTHROPIC_BASE_URL, 'https://api.deepseek.com/anthropic');
  });

  it('drops unmanaged preset values the previous provider wrote, keeps ones the user changed', () => {
    const removed = planClaudeSettingsSync(
      { codemossProviderId: 'minimax', env: { API_TIMEOUT_MS: '3000000' } },
      DEEPSEEK,
      MINIMAX,
    );
    assert.equal(removed.action, 'write');
    if (removed.action !== 'write') return;
    assert.equal('API_TIMEOUT_MS' in removed.nextSettings.env, false);

    const userEdited = planClaudeSettingsSync(
      { codemossProviderId: 'minimax', env: { API_TIMEOUT_MS: '600000' } },
      DEEPSEEK,
      MINIMAX,
    );
    assert.equal(userEdited.action, 'write');
    if (userEdited.action !== 'write') return;
    assert.equal(userEdited.nextSettings.env.API_TIMEOUT_MS, '600000');
  });

  it('does not drop unmanaged values when settings.json was written by another provider', () => {
    const decision = planClaudeSettingsSync(
      { codemossProviderId: 'someone-else', env: { API_TIMEOUT_MS: '3000000' } },
      DEEPSEEK,
      MINIMAX,
    );
    assert.equal(decision.action, 'write');
    if (decision.action !== 'write') return;
    assert.equal(decision.nextSettings.env.API_TIMEOUT_MS, '3000000');
  });

  it('replaces top-level provider fields the new provider sets', () => {
    const decision = planClaudeSettingsSync(
      { model: 'old-model', codemossProviderId: 'old' },
      buildProvider('p1', 'claude-sonnet-4-6'),
      buildProvider('old', 'old-model'),
    );
    assert.equal(decision.action, 'write');
    if (decision.action !== 'write') return;
    assert.equal(decision.nextSettings.model, 'claude-sonnet-4-6');
    assert.equal(decision.nextSettings.codemossProviderId, 'p1');
  });

  it('preserves non-managed top-level fields (hooks, custom)', () => {
    const decision = planClaudeSettingsSync(
      { hooks: { PreToolUse: [] }, custom: 42 },
      buildProvider('p1', 'claude-sonnet-4-6'),
    );
    assert.equal(decision.action, 'write');
    if (decision.action !== 'write') return;
    assert.deepEqual(decision.nextSettings.hooks, { PreToolUse: [] });
    assert.equal(decision.nextSettings.custom, 42);
  });

  it('ignores non-managed fields carried by the provider settingsConfig', () => {
    const provider = buildProvider('p1', 'claude-sonnet-4-6');
    (provider.settingsConfig as any).hooks = { PreToolUse: ['x'] };
    (provider.settingsConfig as any).permissions = { allow: ['Bash(ls)'] };
    const decision = planClaudeSettingsSync(undefined, provider);
    assert.equal(decision.action, 'write');
    if (decision.action !== 'write') return;
    assert.equal('hooks' in decision.nextSettings, false);
    assert.equal('permissions' in decision.nextSettings, false);
  });
});

describe('Claude switch back to CLI', () => {
  it('removes only unchanged provider values, preserving hand edits and unrelated settings', () => {
    const env = { ...MINIMAX.settingsConfig.env, API_TIMEOUT_MS: 'manual', HTTP_PROXY: 'manual' };
    const decision = planClaudeSettingsSync(
      { codemossProviderId: MINIMAX.id, env, model: 'manual', mcpServers: { a: {} } },
      { id: '__cli_login__' },
      MINIMAX,
    );
    assert.deepEqual(decision, {
      action: 'write',
      nextSettings: { env: { API_TIMEOUT_MS: 'manual', HTTP_PROXY: 'manual' }, model: 'manual', mcpServers: { a: {} } },
    });
    assert.ok(env.ANTHROPIC_BASE_URL);
  });

  it('does not let provider env overwrite a proxy or inject shell startup options', () => {
    const decision = planClaudeSettingsSync(
      { env: { HTTP_PROXY: 'manual' } },
      { id: 'test', settingsConfig: { env: { ANTHROPIC_API_KEY: 'demo', HTTP_PROXY: 'other', NODE_OPTIONS: 'ignored' } } },
    );
    assert.equal(decision.action, 'write');
    if (decision.action === 'write') assert.deepEqual(decision.nextSettings.env, { HTTP_PROXY: 'manual', ANTHROPIC_API_KEY: 'demo' });
  });
});

it('declines CLI login when a different writer owns an old endpoint', () => {
  const settings = { codemossProviderId: 'other', env: { ANTHROPIC_BASE_URL: 'https://demo.test' } };
  assert.throws(() => planClaudeSettingsSync(settings, { id: '__cli_login__' }, DEEPSEEK), /conflict/i);
  assert.equal(settings.env.ANTHROPIC_BASE_URL, 'https://demo.test');
});

it('preserves hand-edited preferences during a managed switch, even when the next preset includes them', () => {
  const manual = {
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'custom',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'custom',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    API_TIMEOUT_MS: '15000',
  };
  const next = {
    id: 'new',
    settingsConfig: {
      env: { ...DEEPSEEK.settingsConfig.env, API_TIMEOUT_MS: '1000', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '0' },
      temperature: 0.8,
    },
  };
  const result = planClaudeSettingsSync({
    codemossProviderId: MINIMAX.id,
    env: { ...MINIMAX.settingsConfig.env, ...manual },
    temperature: 0.2,
  }, next, MINIMAX);
  assert.deepEqual(result, {
    action: 'write',
    nextSettings: {
      codemossProviderId: next.id,
      env: { ...DEEPSEEK.settingsConfig.env, ...manual },
      temperature: 0.2,
    },
    preserved: ['env.ANTHROPIC_DEFAULT_SONNET_MODEL', 'env.API_TIMEOUT_MS', 'env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'temperature'],
  });
});

it('does not claim user model settings without a matching ownership marker', () => {
  const settings = { model: 'manual', env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: 'local' } };
  const result = planClaudeSettingsSync(settings, buildProvider('p1', 'provider-model'));
  assert.equal(result.action, 'write');
  if (result.action === 'write') {
    assert.equal(result.nextSettings.model, 'manual');
    assert.equal(result.nextSettings.env.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'local');
  }
});
