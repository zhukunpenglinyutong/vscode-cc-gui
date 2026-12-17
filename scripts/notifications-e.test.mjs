import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

function sidebar(bridge, providers, viewType, shown) {
  const page = openPage(bridge);
  const raw = page.binding().webview;
  const subscribe = () => ({ dispose() {} });
  raw.asWebviewUri = () => 'https://test.invalid';
  raw.onDidReceiveMessage = subscribe;
  raw.cspSource = 'https://test.invalid';
  providers.get(viewType).resolveWebviewView({
    webview: raw, viewType, show: () => shown.push(viewType),
    onDidChangeVisibility: subscribe, onDidDispose: subscribe,
  });
  return page;
}

test('both runtime completions reveal only their original live sidebar and exclude chat content', async t => {
  const { bridge, vscode, providers } = activatePreview(t, process.env.CCGUI_PACKAGED);
  const notices = [], shown = [];
  vscode.workspace.isTrusted = true;
  vscode.window.state = {focused:false};
  vscode.window.showInformationMessage = (text, action) => new Promise(resolve => {
    notices.push({text, open:() => resolve(action)});
  });
  const left = sidebar(bridge, providers, 'ccGui.mainView', shown);
  const right = sidebar(bridge, providers, 'ccGui.secondaryView', shown);
  await left.reload();
  await right.reload();
  assert.ok(await left.send('set_task_completion_notification_enabled', {taskCompletionNotificationEnabled:true}));
  assert.ok(await left.send('send_message', {text:'quick synthetic-private'}));
  await waitFor('Claude completion', () => !left.active().length);
  assert.equal(notices.length, 1);
  assert.ok(await right.send('create_new_session', {provider:'codex'}));
  assert.ok(await right.send('send_message', {text:'quick synthetic-private'}));
  await waitFor('Codex completion', () => !right.active().length);
  assert.equal(notices.length, 2);
  assert.ok(!JSON.stringify(notices).includes('synthetic-private'));
  assert.ok(await right.send('create_new_session',{provider:'codex'}));
  notices[1].open();
  notices[0].open();
  await Promise.resolve();
  assert.deepEqual(shown,['ccGui.mainView']);
});
