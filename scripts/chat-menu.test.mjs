import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

async function snapshot(page) {
  const requestId = randomUUID();
  assert.equal(await page.send('chat_process', { action: 'list', requestId }), true);
  return page.messages.find(message => message.type === 'chat_process_snapshot' && message.requestId === requestId).process;
}

test('chat menu only controls the observed process and turn of its own page', async t => {
  const { bridge, vscode } = activatePreview(t);
  vscode.workspace.isTrusted = true;
  const a = openPage(bridge, { provider: 'claude' });
  const b = openPage(bridge, { provider: 'claude' });
  await a.reload();
  await b.reload();
  assert.equal(await snapshot(a), null);
  assert.ok(await a.send('send_message', { text: 'quick' }));
  assert.ok(await b.send('send_message', { text: 'quick' }));
  await waitFor('idle daemons', () => !a.active().length && !b.active().length);
  const first = await snapshot(a);
  const other = await snapshot(b);
  assert.notEqual(first.pid, other.pid);
  assert.ok(!('command' in first));
  const stop = (page, row, action = 'kill') => page.send('chat_process', { action, pid: row.pid, id: row.id });
  assert.equal(await stop(a, other), false);
  assert.equal(await a.send('kill_all_orphans'), false);
  assert.equal(await a.send('kill_node_process', { pid: other.pid }), false);
  assert.ok(await a.send('send_message', { text: 'hold' }));
  assert.equal(await stop(a, first), false);
  const active = await snapshot(a);
  assert.ok(active.activeRequestCount > 0);
  assert.equal(await stop(a, active, 'restart'), true);
  await waitFor('turn closed', () => !a.active().length);
  assert.equal(await snapshot(a), null);
  assert.ok(await a.send('send_message', { text: 'quick' }));
  await waitFor('replacement', () => !a.active().length);
  assert.equal(await stop(a, active), false);
  assert.notEqual((await snapshot(a)).id, active.id);
  assert.equal((await snapshot(b)).id, other.id);
  assert.ok(await stop(b, other));
  assert.equal(await snapshot(b), null);
});

for (const provider of ['claude', 'codex']) {
  test(provider + ' attaches the chosen prompt to the native turn and keeps the typed message intact', async t => {
    const { bridge, vscode } = activatePreview(t);
    vscode.workspace.isTrusted = true;
    const page = openPage(bridge, { provider });
    await page.reload();
    const packets = [];
    const write = bridge._daemons.write.bind(bridge._daemons);
    bridge._daemons.write = (binding, packet, ...rest) => {
      if (packet.method === provider + '.send') packets.push(packet.params);
      return write(binding, packet, ...rest);
    };
    const agent = { id: 'one', name: 'review', prompt: 'menu fixture instructions' };
    assert.equal(await page.send('send_message', { text: 'quick', agent: { ...agent, prompt: 42 } }), false);
    assert.equal(packets.length, 0);
    assert.equal(await page.send('send_message', { text: 'quick', agent, streaming: false }), true);
    await waitFor('completed turn', () => !page.active().length);
    assert.equal(packets.length, 1);
    const [request] = packets;
    assert.equal(request.text, 'quick');
    if (provider === 'claude') {
      assert.equal(request.agentPrompt, agent.prompt);
      assert.equal(request.streaming, false);
    } else {
      assert.equal(request.additionalContext.agent_prompt.value, agent.prompt);
      assert.equal(request.agent, undefined);
    }
    const rows = JSON.parse(page.messages.findLast(m => m.name === 'updateMessages').args[0]);
    assert.equal(rows[0].content, 'quick');
    assert.doesNotMatch(JSON.stringify(rows), /menu fixture instructions/);
  });
}

test('Codex buffers incremental snapshots until finish when streaming is off, then resumes on the next turn', async t => {
  const { loadHost } = await import('./test/load-host.mjs');
  const { CodexTranscript } = loadHost('src/bridge/services/CodexTranscript.ts');
  const messages = [];
  const binding = { page: { view: { postMessage: msg => messages.push(msg) } } };
  const transcript = new CodexTranscript(binding, () => messages.length);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const text = value => transcript.line('[MESSAGE] ' + JSON.stringify({
    type: 'assistant', codexItemId: 'row', message: { content: [{ type: 'text', text: value }] },
  }), 'thread');
  transcript.start('first', { text: 'question', streaming: false });
  text('partial');
  t.mock.timers.tick(1000);
  transcript.restore();
  assert.doesNotMatch(JSON.stringify(messages), /partial/);
  text('final answer');
  transcript.finish();
  assert.match(JSON.stringify(messages), /final answer/);
  transcript.start('second', { text: 'again', streaming: true });
  text('partial');
  t.mock.timers.tick(1000);
  assert.match(JSON.stringify(messages), /partial/);
  transcript.finish();
});
