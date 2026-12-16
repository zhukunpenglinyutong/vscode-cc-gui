import { expect, it } from 'vitest';
import { templateSelection } from './templateSelection';

const seed = { provider: 'claude' as const, permissionMode: 'plan', model: 'sonnet[1m]', reasoningEffort: 'high' };

it('seeds only the chosen provider, preserving preferences for other channels', () => {
  const prior = { provider: 'pi', piModel: 'custom', codexModel: 'stored' };
  expect(templateSelection(prior, seed)).toEqual({
    ...prior, provider: 'claude', claudePermissionMode: 'plan', claudeModel: 'sonnet[1m]',
    longContextEnabled: true, reasoningEffort: 'high',
  });
  expect(templateSelection(prior, { ...seed, provider: 'codex', model: 'test' })).toMatchObject({
    provider: 'codex', codexModel: 'test', piModel: 'custom',
  });
  expect(templateSelection(prior, undefined)).toBe(prior);
});
