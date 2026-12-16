import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadHost } from './test/load-host.mjs';

const cases = [
  {
    kind: 'permission', request: 'request-', response: 'response-', event: 'permission_decision',
    show: 'showPermissionDialog', close: 'forceClosePermissionDialog',
    input: { toolName: 'Read', inputs: { file_path: 'one' } },
    decision: { allow: true, remember: true }, accepted: { allow: true }, denied: { allow: false },
  },
  {
    kind: 'askUserQuestion', request: 'ask-user-question-', response: 'ask-user-question-response-',
    event: 'ask_user_question_response', show: 'showAskUserQuestionDialog', close: 'forceCloseAskUserQuestionDialog',
    input: { toolName: 'AskUserQuestion', questions: [{ question: '颜色?', options: ['A', 'B'], multiSelect: true }] },
    decision: { answers: { '颜色?': ['A', 'B'] } }, accepted: { answers: { '颜色?': ['A', 'B'] } }, denied: { answers: {} },
  },
  {
    kind: 'planApproval', request: 'plan-approval-', response: 'plan-approval-response-',
    event: 'plan_approval_response', show: 'showPlanApprovalDialog', close: 'forceClosePlanApprovalDialog',
    input: { toolName: 'ExitPlanMode', plan: 'plan', allowedPrompts: [] },
    decision: { approved: true, targetMode: 'acceptEdits', message: 'ok:\n好' },
    accepted: { approved: true, targetMode: 'acceptEdits', message: 'ok:\n好' },
    denied: { approved: false, targetMode: 'default' },
  },
];

function fixture(t, currentPage) {
  const state = new Map();
  const memory = {
    get: (key, fallback) => state.get(key) ?? fallback,
    update: async (key, value) => state.set(key, value),
  };
  const warnings = [];
  const { PermissionIpcService } = loadHost('src/bridge/services/PermissionIpcService.ts', {
    window: { showWarningMessage: warning => warnings.push(warning) },
  });
  const { PermissionHandler } = loadHost('src/bridge/handlers/PermissionHandler.ts');
  const p = { messages: [], postMessage(message) { this.messages.push(message); } };
  const q = { messages: [], postMessage(message) { this.messages.push(message); } };
  const owners = new Map([['p', { webview: p, bindingId: 'P' }], ['q', { webview: q, bindingId: 'Q' }]]);
  const ipc = new PermissionIpcService({ appendLine() {} }, id => owners.get(id), memory, () => 30, currentPage);
  const { CLAUDE_PERMISSION_DIR: dir, CLAUDE_SESSION_ID: sessionId } = ipc.daemonEnvironment();
  const modes = [];
  const handler = new PermissionHandler(ipc, (webview, mode) => modes.push({ webview, mode }));
  t.after(() => ipc.dispose());
  function request(item, id = 'first', bridgeRequestId = 'p') {
    const filename = join(dir, item.request + sessionId + '-' + id + '.json');
    const response = join(dir, item.response + sessionId + '-' + id + '.json');
    const input = { ...item.input, requestId: id, bridgeRequestId, timestamp: new Date().toISOString() };
    const before = owners.get(bridgeRequestId)?.webview.messages.length;
    writeFileSync(filename, JSON.stringify(input));
    ipc.scanToolPermissionRequestFiles();
    const shown = owners.get(bridgeRequestId)?.webview.messages.slice(before).findLast(message => message.name === item.show);
    const dialog = JSON.parse(shown?.args[0] ?? '{}');
    const decide = (webview, decision = {}, reply) => handler.handle({
      webview, reply, event: item.event, content: JSON.stringify({ ...item.decision,
        channelId: id, requestId: id, dialogToken: dialog.dialogToken, ...decision }),
    });
    const ack = (webview) => handler.handle({ webview, event: 'dialog_delivery_ack',
      content: JSON.stringify({ targetId: id, dialogToken: dialog.dialogToken, functionName: item.close }) });
    const read = () => JSON.parse(readFileSync(response, 'utf8'));
    return { filename, response, input, dialog, decide, ack, read };
  }
  return { ipc, handler, p, q, request, owners, state, modes, warnings };
}

for (const item of cases) {
  test(item.kind + ': decisions and close acknowledgements stay with their owner, accepted exactly once', t => {
    const { p, q, ipc, request, state, modes } = fixture(t);
    const { decide, ack, response, dialog, read } = request(item);
    assert.ok(dialog.dialogToken);
    decide(q);
    assert.equal(existsSync(response), false);
    decide(p, { dialogToken: 'stale' });
    assert.equal(existsSync(response), false);
    assert.equal(state.size, 0);
    assert.equal(modes.length, 0);
    decide(p);
    assert.deepEqual(read(), item.accepted);
    decide(p, item.denied);
    assert.deepEqual(read(), item.accepted);
    assert.equal(modes.length, item.kind === 'planApproval' ? 1 : 0);
    assert.equal(ipc.pendingShows.size, 0);
    ack(q);
    const before = p.messages.length;
    ipc.replayPendingDialogs(p);
    assert.equal(p.messages.length, before + 1);
    ack(p);
    ipc.replayPendingDialogs(p);
    assert.equal(p.messages.length, before + 1);
    assert.equal(q.messages.length, 0);
  });

  test(item.kind + ': expired dialogs cannot be replayed or committed even if the UI timer is throttled', t => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const { p, ipc, request, state, modes } = fixture(t);
    const { decide, dialog, read } = request(item);
    assert.equal(dialog.deadlineMs, 1_030_000);
    t.mock.timers.tick(30_001);
    ipc.replayPendingDialogs(p);
    decide(p);
    assert.deepEqual(read(), item.denied);
    assert.equal(state.size, 0);
    assert.equal(modes.length, 0);
    assert.equal(ipc.pendingShows.size, 0);
  });

  test(item.kind + ': lost binding, external answer or replaced request blocks stale decisions', t => {
    const { p, q, request, owners, state, modes } = fixture(t);
    const answered = request(item);
    writeFileSync(answered.response, JSON.stringify(item.denied));
    answered.decide(p);
    assert.deepEqual(answered.read(), item.denied);
    const replaced = request(item, 'second');
    writeFileSync(replaced.filename, JSON.stringify({ ...replaced.input, bridgeRequestId: 'q' }));
    replaced.decide(p);
    assert.equal(existsSync(replaced.response), false);
    assert.equal(existsSync(replaced.filename), true);
    const orphan = request(item, 'third');
    owners.set('p', owners.get('q'));
    orphan.decide(p);
    assert.equal(existsSync(orphan.response), false);
    assert.equal(state.size, 0);
    assert.equal(modes.length, 0);
  });
}

test('two reloads keep the same questions, plan, tokens and deadlines while the other page stops', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 100_000 });
  const { ipc, p, q, request } = fixture(t);
  const ask = request(cases[1], 'question');
  const plan = request(cases[2], 'plan');
  const other = request(cases[0], 'permission', 'q');
  assert.equal(p.messages.length, 2);
  const initial = p.messages.slice();
  assert.deepEqual(initial.map(item => item.name), ['showAskUserQuestionDialog', 'showPlanApprovalDialog']);
  assert.ok(initial.every(item => item.type === 'callback'));
  assert.equal(q.messages.length, 1);
  ipc.releaseRequest('q');
  other.decide(q);
  assert.deepEqual(other.read(), cases[0].denied);
  for (let i = 0; i < 2; i++) {
    p.messages.length = 0;
    t.mock.timers.tick(10_000);
    ipc.replayPendingDialogs(p);
    assert.deepEqual(p.messages, initial);
  }
  ask.decide(p);
  assert.deepEqual(ask.read(), cases[1].accepted);
  ipc.releaseWebview(p);
  plan.decide(p);
  assert.deepEqual(plan.read(), cases[2].denied);
  const before = p.messages.length;
  ipc.replayPendingDialogs(p);
  assert.equal(p.messages.length, before);
  assert.equal(ipc.pendingShows.size, 0);
  assert.equal(ipc.completed.size, 0);
});

test('remembered approvals belong only to a live session, even when IDs or webviews are reused', t => {
  const { ipc, p, q, owners, request, state } = fixture(t);
  const permission = cases[0];
  const first = request(permission);
  first.decide(p);
  first.ack(p);
  const second = request(permission, 'second');
  assert.deepEqual(second.read(), { allow: true });
  assert.equal(second.dialog.dialogToken, undefined);
  const anotherPage = request(permission, 'other-page', 'q');
  assert.equal(existsSync(anotherPage.response), false);
  assert.ok(anotherPage.dialog.dialogToken);
  anotherPage.decide(q, { allow: false, remember: false });
  ipc.releaseRequest('p');
  owners.delete('p');
  for (const invalid of ['p', '', null]) {
    const expired = request(permission, 'unknown', invalid);
    expired.decide(p);
    assert.equal(existsSync(expired.response), false);
    assert.equal(ipc.pendingShows.size, 0);
  }
  owners.set('p2', { webview: p, bindingId: 'P2' });
  const next = request(permission, 'next-session', 'p2');
  assert.equal(existsSync(next.response), false);
  assert.ok(next.dialog.dialogToken);
  assert.equal(state.size, 0);
});

test('a fresh host cannot read or answer any prior request, even when the same named turn is active', t => {
  const prior = fixture(t);
  const dialog = prior.request(cases[0]);
  const fresh = fixture(t);
  const oldEnv = prior.ipc.daemonEnvironment();
  const newEnv = fresh.ipc.daemonEnvironment();
  assert.notEqual(oldEnv.CLAUDE_PERMISSION_DIR, newEnv.CLAUDE_PERMISSION_DIR);
  assert.notEqual(oldEnv.CLAUDE_SESSION_ID, newEnv.CLAUDE_SESSION_ID);
  fresh.ipc.scanToolPermissionRequestFiles();
  fresh.ipc.replayPendingDialogs(fresh.p);
  assert.equal(fresh.p.messages.length, 0);
  fresh.handler.handle({ event: cases[0].event, webview: fresh.p,
    content: JSON.stringify({ ...dialog.dialog, allow: true, remember: true }) });
  assert.equal(existsSync(dialog.response), false);
  assert.deepEqual(readdirSync(newEnv.CLAUDE_PERMISSION_DIR), []);
  prior.ipc.dispose();
  assert.equal(existsSync(oldEnv.CLAUDE_PERMISSION_DIR), false);
  assert.equal(existsSync(newEnv.CLAUDE_PERMISSION_DIR), true);
});

test('invalid decisions cannot change mode or affect another question', t => {
  const { p, request, modes } = fixture(t);
  for (const [index, invalid] of [{ allow: 'true' }, { answers: { 'other': 'A' } }, { targetMode: 'other' }].entries()) {
    const item = request(cases[index]);
    item.decide(p, invalid);
    assert.equal(existsSync(item.response), false);
    assert.equal(existsSync(item.filename), true);
    item.decide(p, { ...cases[index].denied, message: undefined });
    assert.deepEqual(item.read(), cases[index].denied);
  }
  assert.equal(modes.length, 0);
});

async function testDshApprovals({ p, ipc, handler, requestContext, ctx }) {
  const { bridgeDshApproval, bridgeModernApproval } = await import('../ai-bridge/services/dsh/events.js');
  const outcomes = [];
  const client = {
    respond: async (_, answer) => outcomes.push(answer.outcome),
    answerRemoteEvent: async (_, _id, answer) => outcomes.push(answer),
  };
  const legacy = () => bridgeDshApproval(client, {
    rpcId: 'rpc', approvalId: 'one', toolName: 'bash', input: { command: 'echo first' },
  }, 'session');
  const modern = () => bridgeModernApproval(client, 'client', {
    eventId: 'two', request: { toolName: 'bash', command: 'echo second' },
  });
  for (const submit of [legacy, modern]) {
    const before = p.messages.length;
    const result = requestContext.run(ctx, submit);
    ipc.scanToolPermissionRequestFiles();
    const shown = p.messages.slice(before).find(entry => entry.name === 'showPermissionDialog');
    if (shown) {
      const { channelId, dialogToken } = JSON.parse(shown.args[0]);
      handler.handle({ webview: p, event: 'permission_decision',
        content: JSON.stringify({ channelId, dialogToken, allow: submit === legacy, remember: true }) });
    }
    assert.equal(await result, true);
    assert.ok(shown, 'each DSH command must receive its own dialog');
  }
  assert.deepEqual(outcomes, ['allowed-once', 'rejected']);
}

test('real daemon IPC and host agree on three callback types, cancellation and turn identity', async t => {
  const { p, q, ipc, handler } = fixture(t);
  const env = ipc.daemonEnvironment();
  const previous = { ...process.env };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  const { requestContext } = await import('../ai-bridge/utils/request-context.js');
  const { requestPermissionFromJava, requestAskUserQuestionAnswers, requestPlanApproval } =
    await import('../ai-bridge/permission-ipc.js');
  const ctx = { id: 'p' };
  const safety = setTimeout(() => { ctx.cancelled = true; }, 3000);
  t.after(() => clearTimeout(safety));
  assert.equal(await requestPermissionFromJava('Read', { __bridgeRequestId: 'q' }), false);
  const pending = requestContext.run(ctx, () => [
    requestPermissionFromJava('Read', { file_path: 'one', __bridgeRequestId: 'q' }),
    requestAskUserQuestionAnswers(cases[1].input),
    requestPlanApproval(cases[2].input),
  ]);
  try {
    ipc.scanToolPermissionRequestFiles();
    assert.equal(q.messages.length, 0);
    for (const item of cases) {
      const message = p.messages.find(entry => entry.name === item.show);
      const payload = JSON.parse(message.args[0]);
      assert.equal(payload.inputs?.__bridgeRequestId, undefined);
      handler.handle({ webview: p, event: item.event,
        content: JSON.stringify({ channelId: payload.channelId, requestId: payload.requestId,
          dialogToken: payload.dialogToken, ...item.decision }) });
    }
    assert.deepEqual(await Promise.all(pending), [true, cases[1].decision.answers, cases[2].accepted]);
    await t.test('remembering a DSH tool cannot approve a different nested command', () =>
      testDshApprovals({ p, ipc, handler, requestContext, ctx }));
    const abort = requestContext.run(ctx, () => requestPermissionFromJava('Edit', { file_path: 'two' }));
    ctx.cancelled = true;
    assert.equal(await abort, false);
    assert.deepEqual(readdirSync(env.CLAUDE_PERMISSION_DIR), []);
  } finally {
    ctx.cancelled = true;
  }
});

test('earlier page handles cannot decide or acknowledge a close even with a matching token', t => {
  let current;
  const { ipc, p, request } = fixture(t, () => current);
  const page = () => ({ postMessage(message) { p.messages.push(message); } });
  current = page();
  const old = current;
  const pending = request(cases[0]);
  current = page();
  ipc.replayPendingDialogs(p);
  current = page();
  ipc.replayPendingDialogs(p);
  const replies = [];
  pending.decide(old, {}, (ok, code) => replies.push({ ok, code }));
  assert.deepEqual(replies, [{ ok: false, code: 'dialog_unavailable' }]);
  assert.equal(existsSync(pending.response), false);
  pending.decide(current);
  assert.deepEqual(pending.read(), cases[0].accepted);
  pending.ack(old);
  p.messages.length = 0;
  ipc.replayPendingDialogs(p);
  assert.deepEqual(p.messages.map(entry => entry.name), [cases[0].close]);
  pending.ack(current);
  ipc.replayPendingDialogs(p);
  assert.equal(p.messages.length, 1);
});

test('a daemon that withdraws its question before cancellation leaves no response for a later turn', t => {
  const { ipc, p, request, warnings } = fixture(t);
  const question = request(cases[1]);
  unlinkSync(question.filename);
  ipc.releaseRequest('p');
  assert.equal(existsSync(question.response), false);
  assert.equal(ipc.pendingShows.size, 0);
  assert.equal(p.messages.at(-1).name, cases[1].close);
  assert.deepEqual(warnings, []);
});
