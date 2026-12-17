import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';
import { installCliF, startDshF } from './test/cli-f.mjs';

test('F history uses the installed host, scoped list and loader on each CLI channel', async t => {
  const { bridge, vscode, env, root } = activatePreview(t,process.argv[2],false,installCliF);
  vscode.workspace.isTrusted = true;
  t.after(await startDshF(env.HOME,join(root,'P')));
  const page = openPage(bridge);
  await page.reload();
  for (const provider of ['grok','zcode','kimi','opencode','pi','omp','dsh','minimax','gemini']) {
    const transitionToken = 'switch-' + provider;
    assert.equal(await page.send('create_new_session',{provider,transitionToken}),true,provider);
    const requestId = 'list-' + provider;
    const ok = await page.send('load_history_data',{provider,requestId});
    const result = JSON.parse(page.messages.findLast(row=>row.type === 'history_data').content);
    assert.equal(result.cliRequestId,requestId);
    assert.equal(result.provider,provider);
    if (!process.getBuiltinModule('node:sqlite') && (provider === 'gemini' || provider === 'minimax')) {
      assert.equal(ok,false,provider);
      assert.equal(result.success,false);
      assert.match(result.error,/SQLite/);
      assert.equal(page.binding().sessionId,'');
      continue;
    }
    assert.equal(ok,true,provider);
    const target = result.sessions.find(row=>provider === 'pi' ? row.sessionId.startsWith('older-')
      : provider === 'opencode' ? row.sessionId.startsWith('ses_json_') : true);
    assert.ok(target,provider);
    assert.equal(await page.send('load_session',{provider,sessionId:target.sessionId,transitionToken:'load-'+provider}),true,provider);
    assert.equal(page.binding().sessionId,target.sessionId);
    await page.reload();
    assert.equal(page.messages.findLast(row=>row.type==='history_window').info.provider,provider);
    assert.equal(await page.send('delete_session',target.sessionId),false);
    assert.equal(page.binding().sessionId,target.sessionId);
  }
});
