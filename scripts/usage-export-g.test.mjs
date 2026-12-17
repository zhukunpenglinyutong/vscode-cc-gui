import test from 'node:test';
import assert from 'node:assert/strict';
import { crc32, deflateSync } from 'node:zlib';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadHost } from './test/load-host.mjs';

function chunk(type,data=Buffer.alloc(0)) {
  const result=Buffer.alloc(data.length+12);
  result.writeUInt32BE(data.length);
  result.write(type,4);
  result.set(data,8);
  result.writeUInt32BE(crc32(result.subarray(4,-4)),result.length-4);
  return result;
}
const csv='2026-02-04,Claude,155,130,25,0,,0.050000,1';
function poster(w=1260,h=1656,compressed=deflateSync(Buffer.alloc((w*4+1)*h))) {
  const header=Buffer.alloc(13);
  header.writeUInt32BE(w);
  header.writeUInt32BE(h,4);
  header[8]=8;
  header[9]=6;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('tEXt',Buffer.from('private metadata')),chunk('IDAT',compressed),chunk('IEND')]).toString('base64');
}

test('only daily CSV and decoded bounded PNG reach a new native target, cancel returns null',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'exports-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  let path,dialogs=0;
  const {LocalUsageHandler}=loadHost('src/bridge/handlers/UsageStatisticsHandler.ts',{
    workspace:{isTrusted:true},Uri:{file:fsPath=>({scheme:'file',fsPath})},
    window:{showSaveDialog:async()=>{dialogs++;return path && {scheme:'file',fsPath:path};}},
  });
  const handler=new LocalUsageHandler({});
  const messages=[];
  const webview={postMessage:m=>messages.push(m)};
  async function send(data) {
    const id=String(messages.length);
    await handler.handle({event:'usage_export',webview,content:JSON.stringify({id,...data})});
    const result=messages.at(-1);
    assert.equal(result.name,'onUsageExport');
    assert.equal(result.args[0],id);
    return result.args[1];
  }
  assert.equal(await send({csv}),null);
  path=join(dir,'usage.csv');
  for(const invalid of ['=formula',csv+'\nsecret',csv.replace('155','-1'),csv.replace('Claude','unknown')]) {
    assert.equal(await send({csv:invalid}),false);
  }
  assert.equal(dialogs,1);
  assert.equal(await send({csv}),true);
  const before=readFileSync(path,'utf8');
  assert.equal(before,'\uFEFFDate,Source,Tokens,Input,Output,Cache,Reasoning,USD,Chats\r\n'+csv);
  assert.equal(await send({csv:csv.replace('Claude','All')}),false);
  assert.equal(readFileSync(path,'utf8'),before);
  path=join(dir,'share.png');
  for(const png of ['garbage',poster(1,2),poster(1260,1656,Buffer.from('broken')),poster()+'AAA=']) {
    assert.equal(await send({action:'save',png}),false);
    assert.equal(existsSync(path),false);
  }
  assert.equal(await send({action:'save',png:poster()}),true);
  assert.doesNotMatch(readFileSync(path,'latin1'),/private metadata/);
});

test('closing a page while the file picker is open revokes its write',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'exports-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'late.csv');
  let choose;
  const picker=new Promise(resolve=>{choose=resolve;});
  const {LocalUsageHandler}=loadHost('src/bridge/handlers/UsageStatisticsHandler.ts',{
    workspace:{isTrusted:true},Uri:{file:fsPath=>({scheme:'file',fsPath})},window:{showSaveDialog:()=>picker},
  });
  const handler=new LocalUsageHandler({});
  const webview={postMessage(){assert.fail('late reply');}};
  const result=handler.handle({event:'usage_export',webview,content:JSON.stringify({id:'x',csv})});
  handler.release(webview);
  choose({scheme:'file',fsPath:path});
  await result;
  assert.equal(existsSync(path),false);
});
