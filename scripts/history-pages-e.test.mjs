import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';

export async function longHistory(t) {
  const { bridge, vscode, env } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const cwd = page.binding().cwd;
  const file = join(env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'long.jsonl');
  const rows = Array.from({length: 130}, (_,i) => {
    const type = i % 2 ? 'assistant' : 'user';
    return JSON.stringify({ type, sessionId: 'long', cwd, uuid: 'row-'+i, parentUuid: i ? 'row-'+(i-1) : null,
      timestamp: new Date(1700000000000+i*1000).toISOString(),
      message: { role:type, content: i === 55 ? 'x'.repeat(140000) : 'line-'+i } });
  });
  writeFileSync(file,rows.join('\n')+'\n');
  const target = { provider:'claude',sessionId:'long' };
  assert.ok(await page.send('load_session',{...target,transitionToken:'page1'}));
  return { page, target, file, bridge, vscode };
}

test('E1 real preview keeps old turns out of live snapshots and requires matching render receipts',async t=>{
  const { page, target } = await longHistory(t);
  const snapshot = () => JSON.parse(page.messages.findLast(m=>m.name==='updateMessages').args[0]);
  assert.equal(snapshot().length,60);
  assert.equal(snapshot()[0].content,'line-70');
  const first = page.messages.findLast(m=>m.type==='history_window').info;
  const ack = (name, pageId) => page.send(name,{...target,pageId});
  assert.equal(await ack('history_dom_committed','stale'),false);
  assert.equal(await ack('history_render_complete',first.pageId),false);
  assert.ok(await ack('history_dom_committed',first.pageId));
  assert.ok(await ack('history_render_complete',first.pageId));
  const read = (beforeTurn,requestId) => page.send('load_claude_history_page',{...target,beforeTurn,requestId});
  assert.equal(await read(34,'a'),false);
  assert.ok(await read(35,'b'));
  const parts = page.messages.filter(m=>m.type==='history_part');
  assert.ok(parts.length>1);
  const serialized = parts.map(m=>m.chunk).join('');
  assert.ok(parts.every((m,i) => m.serializedChars === serialized.length && m.index === i && m.count === parts.length));
  const rows = JSON.parse(serialized);
  assert.equal(rows[0].content,'line-10');
  assert.equal(rows.at(-1).content,'line-69');
  assert.ok(await read(35,'retry'));
  assert.equal(await ack('history_dom_committed',parts[0].info.pageId),false);
  const id = page.messages.findLast(m=>m.type==='history_part').info.pageId;
  assert.ok(await ack('history_dom_committed',id));
  assert.ok(await ack('history_render_complete',id));
  assert.equal(await read(35,'stale'),false);
  assert.equal(await page.send('load_codex_history_page',{...target,beforeTurn:5,requestId:'x'}),false);
  assert.ok(await read(5,'final'));
  await page.reload();
  assert.equal(snapshot().length,60);
  assert.equal(page.messages.findLast(m=>m.type==='history_window').info.fromTurn,35);
});

test('the question directory can read an unloaded turn without consuming its normal page cursor', async t=>{
  const {page,target} = await longHistory(t);
  const read = async (event,payload) => {
    const start = page.messages.length;
    assert.ok(await page.send(event,{...target,...payload}));
    const replies = page.messages.slice(start).filter(m=>m.name==='receiveHistoryDirectory');
    assert.ok(replies.every(m=>m.args[0]===payload.requestId));
    return JSON.parse(replies.map(m=>m.args[3]).join(''));
  };
  const prompts = await read('load_turn_directory',{requestId:'directory'});
  assert.equal(prompts.length,35);
  assert.equal(prompts[27].text,'line-54');
  const rows = await read('load_history_turn',{...prompts[27],requestId:'jump'});
  assert.equal(rows[1].content.length,140000);
  assert.equal(await page.send('load_history_turn',{...target,turn:1,id:prompts[0].id,requestId:'wrong'}),false);
  assert.equal(await page.send('load_turn_directory',{...target,provider:'codex',requestId:'wrong'}),false);
  assert.ok(await page.send('load_claude_history_page',{...target,requestId:'next',beforeTurn:35}));
  assert.equal(page.messages.filter(m=>m.name==='updateMessages').length,1);
});

test('E7 native 10,000 turns plus pending prompt survive an empty intermediate page and keep the full index',async t=>{
  const { bridge,vscode } = activatePreview(t,process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  assert.ok(await page.send('create_new_session',{provider:'codex',transitionToken:'codex'}));
  const thread = {id:'long-native',cwd:page.binding().cwd};
  let remaining = 10001;
  let pages = 0;
  bridge._codexHistory.call = async (_,method,{params})=>{
    if (method === 'codex.listThreads') return {data:[thread]};
    assert.equal(method,'codex.readHistoryPage');
    assert.equal(params.cursor,pages ? String(pages) : null);
    const count = ++pages === 2 ? 0 : Math.min(params.limit,remaining);
    remaining -= count;
    const messages = Array.from({length:count},(_,n)=>{
      const uuid = String(remaining+n+1);
      return {type:'user',raw:{type:'user',uuid,codexThreadId:thread.id,
        message:{role:'user',content:[{type:'text',text:'Turn '+uuid}]}}};
    });
    return {messages,thread,cursor:remaining ? String(pages) : null, complete:!remaining};
  };
  assert.ok(await page.send('codex_native_list_threads',{requestId:'first'}));
  const target = {provider:'codex',sessionId:thread.id};
  assert.ok(await page.send('load_session',{...target,transitionToken:'long'}));
  const info = page.messages.findLast(m=>m.type==='history_window').info;
  assert.equal(info.totalTurns,10001);
  assert.equal(info.fromTurn,9971);
  assert.equal(info.loadedMessageCount,30);
  assert.equal(remaining,0);
  assert.ok(await page.send('load_history_turn',{...target,turn:0,id:'1',requestId:'oldest'}));
  assert.equal(JSON.parse(page.messages.findLast(m=>m.name==='receiveHistoryDirectory').args[3])[0].content,'Turn 1');
});
