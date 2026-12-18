import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';

async function fixture(t) {
  const {bridge, vscode, env} = activatePreview(t,process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const list = async () => {
    assert.ok(await page.send('load_history_data','claude'));
    return JSON.parse(page.messages.findLast(m=>m.type==='history_data').content);
  };
  return {bridge, page, list, env};
}

test('E3 favorites use current list evidence and reject stale desired state without editing history',async t=>{
  const {page,list,env} = await fixture(t);
  const file = join(env.CLAUDE_CONFIG_DIR,'projects',page.binding().cwd.replace(/[^a-zA-Z0-9]/g,'-'),'demo-target.jsonl');
  const original = readFileSync(file);
  const item = {sessionId:'demo-target',provider:'claude',listId:(await list()).listId,expectedFavorite:false};
  const toggle = data=>page.send('toggle_favorite',data);
  assert.equal(await toggle({...item,provider:'codex'}),false);
  assert.equal(await toggle({...item,sessionId:'other'}),false);
  assert.ok(await toggle(item));
  assert.equal(await toggle(item),false);
  const next = await list();
  assert.equal(next.sessions.find(s=>s.sessionId===item.sessionId).isFavorited,true);
  assert.equal(await toggle({...item,expectedFavorite:true}),false);
  assert.ok(await toggle({...item,listId:next.listId,expectedFavorite:true}));
  assert.deepEqual(readFileSync(file),original);
});

test('E3 manual rename wins even while the host is deriving a title from the same session',async t=>{
  const {page,list,bridge} = await fixture(t);
  const target = {provider:'claude',sessionId:'demo-target'};
  const regenerate = listId=>page.send('regenerate_session_title',{...target,listId,requestId:'r'});
  assert.ok(await regenerate((await list()).listId));
  const second = await list();
  const row = second.sessions.find(s=>s.sessionId===target.sessionId);
  assert.equal(row.hasCustomTitle,false);
  assert.equal(page.messages.findLast(m=>m.type==='history_title')?.title,row.title);
  const service = bridge._historyService;
  const original = service.readClaudePreview.bind(service);
  let release;
  const delay = new Promise(resolve=>{release=resolve;});
  service.readClaudePreview = async id=>{const result=await original(id);await delay;return result;};
  const pending = regenerate(second.listId);
  assert.ok(await page.send('update_title',{...target,listId:second.listId,title:'mine'}));
  release();
  assert.equal(await pending,false);
  assert.equal(await regenerate(second.listId),false);
  assert.equal((await list()).sessions.find(s=>s.sessionId===target.sessionId).title,'mine');
});

test('E3 Codex annotations are bound to the current native list, never archive or foreign rows',async t=>{
  const {page} = await fixture(t);
  assert.ok(await page.send('create_new_session',{provider:'codex',transitionToken:'codex'}));
  const list = async requestId=>{
    assert.ok(await page.send('codex_native_list_threads',{requestId}));
    return JSON.parse(page.messages.findLast(m=>m.name==='onCodexNativeData').args[0]).data[0];
  };
  const row = await list('first');
  const data = {provider:'codex', sessionId:row.id, listId:row.listId, expectedFavorite:false};
  assert.ok(row.listId);
  assert.equal(await page.send('toggle_favorite',{...data,sessionId:'codex-Q'}),false);
  assert.ok(await page.send('toggle_favorite',data));
  assert.ok(await page.send('update_title',{...data,title:'native title'}));
  const next = await list('second');
  assert.equal(next.name,'native title');
  assert.equal(next.isFavorited,true);
  assert.equal(await page.send('update_title',{...data,title:'late'}),false);
  assert.equal((await list('third')).name,'native title');
});
