import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadHost } from './test/load-host.mjs';
import { cost, modelName } from '../runtime/usage/parser.mjs';

const { UsageStatisticsService } = loadHost('src/bridge/services/UsageStatisticsService.ts');
const timestamp = Date.UTC(2026, 11, 16, 23, 59, 59);
const turn = {
  workspace: '/P', provider: 'claude', sessionId: 'shared', turnId: 'one', timestamp,
  model: 'claude-sonnet-4', inputTokens: 4, outputTokens: 2, cacheWrite: 0, cacheRead: 1,
  costOverride: 1,
};

function fixture(initial) {
  const state = new Map([['ccg.usageStats', initial]]);
  const context = { globalState: {
    get: key => state.get(key),
    update: async (key, value) => state.set(key, structuredClone(value)),
  }};
  const service = new UsageStatisticsService(context, () => '/P');
  return {
    record: fields => service.recordUsage({ ...turn, ...fields }),
    read: () => state.get('ccg.usageStats'),
    statistics(workspace) {
      const sender = new UsageStatisticsService(context, () => workspace);
      const messages = [];
      sender.postStatistics({ postMessage: m => messages.push(m) });
      assert.equal(messages[0].type, 'update_usage_statistics');
      return JSON.parse(messages[0].content);
    },
  };
}

test('Claude 5 estimates agree with the local history scan, including cache hits and writes', () => {
  const service = new UsageStatisticsService({}, () => '/P');
  function check(id, standard, cached) {
    for (const [model, read, write, expected] of [[id, 0, 0, standard], [id+'[1m]', 20000, 10000, cached]]) {
      const estimate = service.estimateCost(model, 100000, 10000, read, write);
      assert.ok(Math.abs(estimate - expected) < 1e-9, model + ': ' + estimate);
      assert.equal(cost(modelName(model), [100000, 10000, read, write, 0], 12), expected, model);
    }
  }
  check('claude-opus-5', 0.75, 0.8225);
  check('claude-opus-5-fast', 1.5, 1.645);
  check('claude-sonnet-5', 0.30, 0.329);
  for (const minor of ['5-5', '5-6', '5.5', '5.6']) {
    check('claude-opus-' + minor, 0.60, 0.654);
    check('claude-sonnet-' + minor, 0.30, 0.327);
  }
  check('us.anthropic.claude-opus-5-6-20261222', 0.60, 0.654);
});

test('Claude long context is the fallback only for Claude when no runtime limit arrived', () => {
  const service = new UsageStatisticsService({}, () => '/P');
  function limit(model, provider = 'claude', maxTokens) {
    const events = [];
    service.postUsageUpdate({ postMessage: msg => events.push(msg) }, 50000, { model, provider, maxTokens });
    return JSON.parse(events[0].content).maxTokens;
  }
  for (const id of ['claude-opus-5-6', 'claude-sonnet-5-6']) {
    assert.equal(limit(id), 200000);
    assert.equal(limit(id+'[1m]'), 1000000);
    assert.equal(limit(id+'[1m]', 'claude', 250000), 250000);
    assert.equal(limit(id+'[1m]', 'codex'), 200000);
  }
});

test('project statistics isolate namesakes and count each interleaved turn only once', () => {
  const { record, statistics, read } = fixture();
  record({ costOverride: 0.25, inputTokens: 100 });
  record({ turnId: 'two', costOverride: 0.5 });
  record({});
  record({ turnId: 'two', costOverride: 2 });
  record({ provider: 'codex', model: 'other', costOverride: 4 });
  record({ workspace: '/Q', model: 'private', costOverride: 8 });
  const p = statistics('/P');
  assert.equal(p.estimatedCost, 7);
  assert.equal(p.totalSessions, 2);
  assert.equal(p.totalUsage.inputTokens, 12);
  assert.equal(p.dailyUsage[0].cost, 7);
  assert.deepEqual(p.byModel.map(s => [s.model, s.totalCost]), [['claude-sonnet-4', 3], ['other', 4]]);
  assert.doesNotMatch(JSON.stringify(p), /private|\/Q/);
  assert.equal(statistics('/Q').estimatedCost, 8);
  assert.equal(read().dailyMap['2026-12-16'].cost, 15);
});

test('a late native ID or a revision after midnight does not create a second charge', () => {
  const { record, statistics, read } = fixture();
  record({ sessionId: '', costOverride: 5 });
  record({ timestamp: timestamp + 3000, costOverride: 0 });
  const p = statistics('/P');
  assert.equal(p.sessions[0].sessionId, turn.sessionId);
  assert.equal(p.estimatedCost, 0);
  assert.equal(p.totalUsage.inputTokens, 4);
  assert.equal(p.dailyUsage.length, 1);
  assert.equal(read().dailyMap['2026-12-16'].cost, 0);
});

test('legacy global totals remain available for rollback without attributing them to a project', () => {
  const legacy = {
    sessions: [{ sessionId: 'shared', model: 'legacy', cost: 0, timestamp, usage: { inputTokens: 12 } }],
    dailyMap: { '2026-12-16': { inputTokens: 12, outputTokens: 0, sessions: 1, cost: 9, modelsUsed: ['legacy'] } },
    extra: 'unchanged',
  };
  const { record, statistics, read } = fixture(structuredClone(legacy));
  record({});
  const before = structuredClone(read());
  const summary = statistics('/P');
  assert.equal(summary.estimatedCost, 1);
  assert.doesNotMatch(JSON.stringify(summary), /legacy/);
  assert.deepEqual(read(), before);
  assert.deepEqual(read().sessions[0], legacy.sessions[0]);
  assert.equal(read().dailyMap['2026-12-16'].cost, 10);
  assert.equal(read().extra, legacy.extra);
});

test('invalid counters and unreadable previous aggregates cannot overwrite valid usage', () => {
  const { record, read } = fixture();
  record({});
  const before = structuredClone(read());
  record({ inputTokens: -1 });
  record({ costOverride: Infinity });
  assert.deepEqual(read(), before);
  const damaged = { sessions: 'invalid', dailyMap: {} };
  const broken = fixture(structuredClone(damaged));
  broken.record({});
  assert.deepEqual(broken.read(), damaged);
});

test('damaged daily aggregate and conflicting native IDs cannot replace an existing charge', () => {
  const { record, read } = fixture();
  record({});
  const before = structuredClone(read());
  record({ sessionId: 'different', inputTokens: 20 });
  assert.deepEqual(read(), before);
  const damaged = { ...before, dailyMap: { '2026-12-16': { cost: 1 } } };
  const broken = fixture(structuredClone(damaged));
  broken.record({ inputTokens: 40 });
  assert.deepEqual(broken.read(), damaged);
});

test('new usage records keep accounting fields without assistant text', () => {
  const { record, read } = fixture();
  record({ summary: 'private assistant text' });
  assert.equal(read().sessions.length, 1);
  assert.doesNotMatch(JSON.stringify(read()), /private assistant text/);
});

test('fractional estimates may be revised down to a zero final charge', () => {
  const { record, read } = fixture();
  for (const value of [0.1, 0.3, 0.05, 0]) record({ costOverride: value });
  assert.equal(read().dailyMap['2026-12-16'].cost, 0);
  assert.equal(read().sessions[0].cost, 0);
});

test('a storage rejection produces a safe warning without exposing backend details', async () => {
  const warnings = [];
  const { UsageStatisticsService } = loadHost('src/bridge/services/UsageStatisticsService.ts', {
    window: { showWarningMessage: message => warnings.push(message) },
  });
  const service = new UsageStatisticsService({ globalState: {
    get: () => undefined,
    update: async () => { throw new Error('private backend details'); },
  } }, () => '/P');
  service.recordUsage(turn);
  await Promise.resolve();
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /private backend details/);
});
