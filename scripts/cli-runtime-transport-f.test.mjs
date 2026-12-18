import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { loadHost } from './test/load-host.mjs';
import { sessionProfile } from './test/session-profile.mjs';
import { waitFor } from './test/runtime-c-host.mjs';
import { installCliF, startDshF } from './test/cli-f.mjs';

function replaceEnv(env) {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env,env);
}

async function setup(t) {
  const { env, root } = sessionProfile({ preview:true });
  const before = {...process.env};
  const cwd = join(root,'P');
  Object.assign(env,installCliF(env.HOME,cwd));
  const close = await startDshF(env.HOME,cwd);
  const ipc = { CLAUDE_PERMISSION_DIR:join(root,'ipc'),CLAUDE_SESSION_ID:randomUUID() };
  mkdirSync(ipc.CLAUDE_PERMISSION_DIR);
  replaceEnv(env);
  const { CliRuntime } = loadHost('src/bridge/services/CliRuntime.ts');
  const { DaemonPool } = loadHost('src/bridge/services/DaemonPool.ts');
  const { getCliToolDefinition } = loadHost('src/cli/cliTools.ts');
  const events = [], owners = new Set();
  const pool = new DaemonPool(()=>spawn(process.execPath,[join(process.cwd(),'ai-bridge/daemon.js')],{
    cwd, env:{...env,...ipc,CCGUI_VSCODE_CLI:'1'},
  }), (packet,binding)=>runtime.packet(binding,packet), ()=>{});
  const runtime = new CliRuntime(pool, process.cwd(),()=>process.execPath,()=>ipc,
    packet=>{events.push(packet);if(packet.done)runtime.finish(packet.id);});
  t.after(async ()=>{
    for (const binding of owners) runtime.release(binding);
    pool.dispose();
    await close();
    replaceEnv(before);
    rmSync(root,{recursive:true,force:true});
  });
  const owner = provider => {
    const binding = {provider,cwd,model:provider === 'omp' ? 'offline/sample' : ''};
    owners.add(binding);
    return binding;
  };
  const bin = binding => env[getCliToolDefinition(binding.provider).envKeys[0]];
  async function send(binding,text,sessionId = '') {
    const id = randomUUID();
    const params = {cwd,message:text,model:binding.model,sessionId,cliPath:bin(binding),
      permissionMode:'default',executionScope:ipc.CLAUDE_SESSION_ID+'/'+randomUUID()};
    assert.equal(runtime.write(binding,{method:binding.provider+'.send',id,params}),true);
    const frames = ()=>events.filter(e=>e.id===id);
    await waitFor(binding.provider,()=>frames().some(e=>e.done));
    return frames();
  }
  return {owner, send, runtime, bin, root, env, ipc, cwd};
}

test('real bridge protocols acknowledge sends, stream multiline text, resume the same session and separate quota', async t => {
  const {owner,send,runtime,bin} = await setup(t);
  for (const provider of ['pi','kimi','opencode','minimax','omp','dsh','grok','zcode','gemini']) {
    await t.test(provider,async ()=>{
      const binding = owner(provider);
      const sent = await send(binding,'line 1\n汉字');
      assert.equal(sent[0].type,'accepted',JSON.stringify(sent));
      assert.equal(sent.at(-1).success,true);
      assert.ok(sent.some(e=>e.line?.includes('offline response')),JSON.stringify(sent));
      const sid = sent.find(e=>e.line?.startsWith('[SESSION_ID] '))?.line.slice(13);
      assert.ok(sid);
      const resumed = await send(binding,'resume',sid);
      assert.equal(resumed.at(-1).success,true);
      assert.ok(resumed.some(e=>e.line==='[SESSION_ID] '+sid),JSON.stringify(resumed));
      assert.ok(resumed.some(e=>e.line?.includes('offline response')),JSON.stringify(resumed));
      assert.doesNotMatch(JSON.stringify(resumed), /late-frame/);
      if (['grok','omp','gemini'].includes(provider)) {
        const quota = await runtime.quota(binding,bin(binding));
        if (provider === 'gemini') assert.equal(quota.windows?.[0]?.remainingPercent,42);
        else assert.equal(quota.capacity_pct,provider === 'omp' ? 37 : 27);
      }
    });
  }
});
