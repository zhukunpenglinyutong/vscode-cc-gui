import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

function fixture(t) {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const saved = new Map();
  bridge.context.workspaceState = {get:k=>saved.get(k),update:async(k,v)=>saved.set(k,v)};
  const page = openPage(bridge);
  const restore = () => {
    const other = openPage(bridge);
    const panel = page.binding().panelId;
    bridge.unregisterWebview(page.binding().webview);
    bridge.restorePage(other.binding().webview,{ccguiPanel:panel});
    return other;
  };
  return { page, restore, bridge, vscode };
}

const target = {provider:'claude',sessionId:'demo-target',transitionToken:'read'};
function status(page) {
  const data = page.messages.findLast(m=>m.name==='updateStartupHistoryLoadState');
  return data && JSON.parse(data.args[0]);
}

test('only a scoped host bookmark restores automatically and the DOM receipt completes recovery',async t=>{
  const {page,restore} = fixture(t);
  await page.reload();
  assert.ok(await page.send('load_session',target));
  const next = restore();
  await next.reload();
  await waitFor('auto restore',()=>next.binding().sessionId===target.sessionId);
  assert.equal(status(next).status,'loading');
  const {info} = next.messages.findLast(m=>m.type==='history_window');
  await next.send('history_dom_committed',info);
  await next.send('history_render_complete',info);
  assert.equal(status(next).status,'loaded');
});

test('history settings enforce 5–120 seconds and manual cancellation preserves the current draft and binding',async t=>{
  const {page,restore,bridge} = fixture(t);
  await page.reload();
  const timeout = n=>page.send('set_history_load_timeout',{historyLoadTimeoutSeconds:n});
  assert.ok(await timeout(5));
  assert.equal(await timeout(121),false);
  assert.equal(await timeout(4),false);
  assert.ok(await timeout(120));
  assert.ok(await page.send('set_load_history_on_startup',{loadHistoryOnStartup:false}));
  assert.ok(await page.send('load_session',target));
  const next = restore();
  await next.reload();
  assert.equal(status(next).status,'unloaded');
  const binding = next.binding();
  const read = bridge._historyService.readClaudePreview.bind(bridge._historyService);
  let resume;
  bridge._historyService.readClaudePreview = () => new Promise(resolve=>{resume=resolve;});
  const waiting = next.send('load_restored_history','');
  await waitFor('pending read',()=>!!resume);
  assert.equal(await next.send('cancel_restored_history','different'),false);
  assert.ok(await next.send('cancel_restored_history',status(next).requestId));
  assert.equal(await waiting,false);
  resume(await read(target.sessionId));
  assert.equal(next.binding(),binding);
  assert.equal(binding.sessionId,'');
  assert.equal(status(next).status,'cancelled');
  bridge._historyService.readClaudePreview = read;
  assert.ok(await next.send('load_restored_history',''));
  assert.equal(next.binding().sessionId,target.sessionId);
});

test('a newer prompt wins over a delayed restore without losing its transcript',async t=>{
  const {page,restore,bridge} = fixture(t);
  await page.reload();
  assert.ok(await page.send('load_session',target));
  const next = restore();
  let release;
  bridge._historyService.readClaudePreview = () => new Promise(resolve=>{release=resolve;});
  await next.reload();
  assert.equal(status(next).status,'loading');
  assert.ok(await next.send('send_message',{text:'quick'}));
  release({title:'stale',rows:[{type:'user',content:'old data'}]});
  await waitFor('quick response',()=>!next.active().length);
  const rows = next.messages.findLast(m=>m.name==='updateMessages').args[0];
  assert.match(rows,/quick/);
  assert.doesNotMatch(rows,/old data/);
  assert.notEqual(next.binding().title,'stale');
  assert.notEqual(next.binding().sessionId,target.sessionId);
  assert.equal(next.binding().resumeId,undefined);
  assert.equal(await next.send('load_restored_history',''),false);
});

test('missing, inaccessible, and damaged history preserve the original binding',async t=>{
  const {page,bridge} = fixture(t);
  await page.reload();
  const owner = page.binding();
  for (const [code,expected] of [['EACCES','denied'],['EPERM','denied'],['EIO','unreadable'],['ENOENT','missing']]) {
    bridge._historyService.readClaudePreview = async()=>{throw Object.assign(new Error('private'),{code});};
    assert.equal(await page.send('load_session',target),false);
    const state = status(page);
    assert.equal(state.status==='missing' ? state.status : state.errorCode,expected);
    assert.equal(page.binding(),owner);
    assert.ok(!page.messages.some(m=>m.name==='clearMessages'));
    assert.doesNotMatch(JSON.stringify(state),/private/);
  }
});

test('restore timeout releases only the owned read and the next retry succeeds',async t=>{
  const {page,bridge} = fixture(t);
  await page.reload();
  const owner = page.binding();
  const read = bridge._historyService.readClaudePreview.bind(bridge._historyService);
  bridge._historyService.readClaudePreview = () => new Promise(()=>{});
  assert.ok(await page.send('set_history_load_timeout',{historyLoadTimeoutSeconds:5}));
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const waiting = page.send('load_session',target);
  t.mock.timers.tick(5000);
  assert.equal(await waiting,false);
  assert.equal(status(page).status,'timeout');
  assert.equal(page.binding(),owner);
  assert.equal(owner.cancelTransition,undefined);
  t.mock.timers.reset();
  bridge._historyService.readClaudePreview = read;
  assert.ok(await page.send('load_session',target));
});

test('reload starts its own automatic recovery before the previous read unwinds', async t => {
  const { page, restore, bridge } = fixture(t);
  await page.reload();
  assert.ok(await page.send('load_session', target));
  const next = restore();
  const reads = [];
  bridge._historyService.readClaudePreview = (id, signal) => new Promise(resolve => {
    reads.push({ id, signal, resolve });
  });
  await next.reload();
  const old = status(next);
  await next.reload();
  assert.equal(reads.length, 2);
  assert.ok(reads[0].signal.aborted);
  assert.equal(reads[1].signal.aborted, false);
  assert.equal(reads[1].id, target.sessionId);
  const active = status(next);
  assert.notEqual(active.requestId, old.requestId);
  assert.equal(await next.send('cancel_restored_history', old.requestId), false);
  reads[0].resolve({ title: 'obsolete title', rows: [{ type: 'user', content: 'obsolete row' }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(status(next), active);
  assert.equal(next.binding().sessionId, '');
  reads[1].resolve({ title: 'current', rows: [{ type: 'user', content: 'recovered' }] });
  await waitFor('latest recovery', () => next.binding().sessionId === target.sessionId);
  const { info } = next.messages.findLast(m => m.type === 'history_window');
  assert.ok(await next.send('history_dom_committed', info));
  assert.ok(await next.send('history_render_complete', info));
  assert.equal(status(next).status, 'loaded');
  assert.equal(status(next).requestId, active.requestId);
  assert.doesNotMatch(JSON.stringify(next.messages), /obsolete/);
});

test('an unaccepted prompt does not consume the bookmark or block a manual retry', async t => {
  const { page, restore, bridge } = fixture(t);
  await page.reload();
  assert.ok(await page.send('load_session', target));
  const next = restore();
  const service = bridge._historyService;
  const read = service.readClaudePreview.bind(service);
  let finish;
  service.readClaudePreview = () => new Promise(resolve => { finish = resolve; });
  await next.reload();
  assert.equal(status(next).status, 'loading');
  assert.equal(await next.send('send_message', { provider: 'codex', text: 'wrong provider' }), false);
  assert.equal(next.binding().resumeId, target.sessionId);
  assert.equal(status(next).retryable, true);
  service.readClaudePreview = read;
  assert.ok(await next.send('load_restored_history', ''));
  const { info } = next.messages.findLast(m => m.type === 'history_window');
  assert.ok(await next.send('history_dom_committed', info));
  assert.ok(await next.send('history_render_complete', info));
  finish({ title: 'late', rows: [{ type: 'user', content: 'obsolete row' }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(next.binding().sessionId, target.sessionId);
  assert.equal(next.binding().resumeId, undefined);
  assert.equal(status(next).status, 'loaded');
  assert.doesNotMatch(JSON.stringify(next.messages), /obsolete/);
});

for (const provider of ['claude','codex']) {
  test('cold restore and Webview replay keep the manual '+provider+' title on the correct page',async t=>{
    const {page,restore}=fixture(t);
    await page.reload();
    const sessionId=provider==='codex'?'codex-demo':'demo-target';
    if (provider==='codex') {
      assert.ok(await page.send('create_new_session',{provider,transitionToken:'change'}));
      assert.ok(await page.send('codex_native_list_threads',{requestId:'list'}));
    }
    assert.ok(await page.send('load_session',{sessionId,provider,transitionToken:'load'}));
    const title = 'Manual '+provider;
    assert.ok(await page.send('update_title',{sessionId,provider,title}));
    const next=restore();
    for (const i of [1,2]) {
      await next.reload();
      await waitFor('title replay',()=>next.messages.filter(m=>m.type==='history_window').length===i);
      assert.equal(next.binding().title,title);
      assert.equal(next.binding().titleSource,'manual');
      const titles = next.messages.filter(m=>m.name==='restoreSessionTitle');
      assert.equal(titles.length,i);
      assert.deepEqual(titles.at(-1).args,[sessionId,title]);
    }
  });
}
