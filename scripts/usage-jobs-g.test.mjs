import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadHost } from './test/load-host.mjs';
import { bridgeFixture } from './test/bridge-fixture.mjs';

const workspace = { isTrusted:true,getConfiguration:()=>({get:()=>process.execPath,inspect:()=>({})}) };
function context(t) {
  const root=mkdtempSync(join(tmpdir(),'usage-host-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  return {extensionPath:process.env.CCGUI_PACKAGED || fileURLToPath(new URL('../',import.meta.url)),globalStorageUri:{fsPath:root}};
}

test('scope jobs to their page, reject stale stops, late frames, invalid batches and untrusted execution',t=>{
  const children=[];
  const fork=(path,args,options)=>{
    assert.equal(options.env.NODE_OPTIONS,undefined);
    assert.equal(options.env.ANTHROPIC_API_KEY,undefined);
    const child=Object.assign(new EventEmitter(),{kill(){this.dead=true;},send(data){this.payload=data;}});
    children.push(child);
    return child;
  };
  const ws={...workspace};
  const {LocalUsageHandler}=loadHost('src/bridge/handlers/UsageStatisticsHandler.ts',{workspace:ws},{child_process:{fork}});
  const handler=new LocalUsageHandler(context(t));
  const messages=[];
  const a={postMessage:m=>messages.push(m.args)},b={...a};
  function action(webview,id,event='usage_sync',source) {
    return handler.handle({webview,event,content:JSON.stringify({id,source})});
  }
  assert.equal(action(a,'first'),true);
  assert.equal(action(a,'second','usage_sync','wrong'),false);
  assert.equal(action(a,'second'),true);
  assert.equal(action(b,'second'),true);
  assert.equal(children[0].dead,true);
  assert.equal(action(a,'first','usage_stop'),false);
  children[0].emit('message',{phase:'done'});
  assert.equal(messages.length,0);
  children[1].emit('message',{phase:'batch',batch:[['private text']]});
  assert.deepEqual(messages,[['second',{phase:'failed'}]]);
  assert.ok(!children[2].dead);
  handler.release(b);
  assert.ok(children[2].dead);
  children[2].emit('exit');
  ws.isTrusted=false;
  assert.equal(action(b,'third'),false);
  assert.equal(children.length,3);
});

test('real preview route starts independent scanner, returns only hourly rows, releases on reload',async t=>{
  const {bridge,webview,messages}=bridgeFixture(process.cwd(),{},workspace);
  const ctx=context(t);
  Object.assign(bridge.context,ctx);
  const prev=process.env.CLAUDE_CONFIG_DIR;
  const dir=join(ctx.globalStorageUri.fsPath,'profile');
  process.env.CLAUDE_CONFIG_DIR=dir;
  t.after(()=>{ if(prev===undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR=prev; });
  mkdirSync(join(dir,'projects/p'),{recursive:true});
  writeFileSync(join(dir,'projects/p/item.jsonl'),JSON.stringify({timestamp:Date.now(),type:'assistant',
    message:{id:'secret-message',content:'private text',usage:{input_tokens:100,output_tokens:20}}}));
  bridge._preview=true;
  bridge._dispatcher=bridge._createDispatcher();
  await bridge.handleWebviewMessage({type:'page_open',epoch:1},webview);
  const send=payload=>bridge.handleWebviewMessage({type:'bridge',epoch:1,revision:1,payload},webview);
  await send('frontend_ready:');
  const done=new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(new Error('missing usage response')),5000);
    webview.postMessage=m=>{
      messages.push(m);
      if(m.name==='onUsageStatistics' && ['done','error','failed'].includes(m.args[1].phase)) {
        clearTimeout(timeout); resolve(m.args[1].phase);
      }
    };
  });
  await send('usage_sync:{"id":"real","source":"Claude"}');
  assert.equal(await done,'done');
  const rows=messages.filter(m=>m.name==='onUsageStatistics').flatMap(m=>m.args[1].batch||[]);
  assert.deepEqual(rows.map(r=>r.slice(4,6)),[[100,20]]);
  assert.doesNotMatch(JSON.stringify(messages),/secret-message|private text|item.jsonl/);
  await send('usage_sync:{"id":"reload"}');
  await bridge.handleWebviewMessage({type:'page_open',epoch:2},webview);
  assert.equal(bridge._localUsage.jobs.jobs.size,0);
  bridge.unregisterWebview(webview);
});
