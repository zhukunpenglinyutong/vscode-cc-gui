import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { loadHost } from './test/load-host.mjs';

test('old stdout, stdin failures and exit cannot affect the replacement or neighbouring process', () => {
  const { DaemonPool } = loadHost('src/bridge/services/DaemonPool.ts');
  const children = [], events = [], exits = [];
  const pool = new DaemonPool(() => {
    const child = Object.assign(new EventEmitter(), { pid: children.length + 1, stdin: new PassThrough(), stdout: new PassThrough() });
    children.push(child);
    return child;
  }, (packet, binding) => events.push([packet.line, binding]), binding => exits.push(binding));
  const p = {}, q = {};
  pool.write(p, {});
  pool.write(q, {});
  pool.release(p);
  pool.write(p, {});
  const data = Buffer.from('{"id":"1","line":"二"}\n');
  children[0].stdout.write(data);
  children[0].stdin.emit('error', new Error('stale'));
  children[0].emit('exit');
  children[1].stdout.write(data.subarray(0, data.length - 4));
  children[1].stdout.write(data.subarray(data.length - 4));
  assert.deepEqual(events, [['二', q]]);
  assert.deepEqual(exits, []);
  assert.deepEqual(pool.pids(), new Set([2, 3]));
  children[2].emit('exit');
  assert.deepEqual(exits, [p]);
  assert.deepEqual(pool.pids(), new Set([2]));
});

test('a node or CLI path refresh drains active bindings before restarting them', () => {
  const { DaemonPool } = loadHost('src/bridge/services/DaemonPool.ts');
  const children = [];
  const pool = new DaemonPool(() => {
    const child = Object.assign(new EventEmitter(), { pid: children.length + 1, stdin: new PassThrough(), stdout: new PassThrough() });
    children.push(child);
    return child;
  }, () => {}, () => assert.fail('an intentional refresh must not abort the active turn'));
  const p = {}, q = {};
  pool.write(p, {});
  pool.write(q, {});
  pool.invalidate(owner => owner === p);
  assert.deepEqual(pool.pids(), new Set([1]));
  pool.write(q, {});
  pool.idle(p);
  assert.deepEqual(pool.pids(), new Set([3]));
  pool.write(p, {});
  assert.equal(pool.pid(p), 4);
  pool.release(p);
  pool.release(q);
  for (const child of children) child.emit('exit');
});

test('the process handler denies a neighbouring daemon and an unmanaged pid without restarting others', async t => {
  const { NodeProcessHandler } = loadHost('src/bridge/handlers/NodeProcessHandler.ts');
  const killed = [];
  t.mock.method(process, 'kill', pid => { killed.push(pid); return true; });
  const callbacks = { getBridgeProcessPids: () => new Set([5, 6]), getBridgeProcessPid: () => 5,
    restartBridgeDaemon: () => killed.push('all') };
  const handler = new NodeProcessHandler({ callbacks, getWorkspacePath: () => '' });
  handler.snapshot = async () => [5, 6].map(pid => ({ pid, ppid: process.pid, command: 'node daemon.js' }));
  handler.delay = async () => {};
  const webview = { postMessage() {} };
  for (const pid of [6, 7, 5]) {
    await handler.handle({ event: 'restart_node_daemon', content: JSON.stringify({ pid }), webview });
  }
  assert.deepEqual(killed, [5]);
});
