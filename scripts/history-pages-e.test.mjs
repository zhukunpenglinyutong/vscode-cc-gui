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
  const rows = JSON.parse(parts.map(m=>m.chunk).join(''));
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
