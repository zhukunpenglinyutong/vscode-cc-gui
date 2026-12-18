import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadHost } from './test/load-host.mjs';
import { bridgeFixture } from './test/bridge-fixture.mjs';

async function preview(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'interactions-')));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const cwd = join(root, 'P');
  mkdirSync(cwd);
  const workspace = { isTrusted:true, getConfiguration: () => ({inspect:() => ({})}) };
  const fixture = bridgeFixture(cwd, {}, workspace);
  const { bridge, webview, messages } = fixture;
  bridge._preview = true;
  bridge._dispatcher = bridge._createDispatcher();
  await bridge.handleWebviewMessage({ type:'page_open', epoch:1 }, webview);
  let sequence = 0;
  const send = async (payload, revision = 1) => {
    const requestId = String(++sequence);
    await bridge.handleWebviewMessage({type:'bridge', payload, requestId, revision, epoch:1}, webview);
    return messages.find(item => item.type === 'bridge_result' && item.requestId === requestId)?.success;
  };
  assert.equal(await send('frontend_ready:'), true);
  return { ...fixture, workspace, cwd, root, send };
}

test('the preview validates display preferences and refuses stale settings from a replaced page', async t => {
  const { send, state, bridge, webview } = await preview(t);
  const zoom = value => 'set_chat_zoom:' + JSON.stringify({chatZoom:value, chatZoomRequestId:'request-1'});
  assert.equal(await send(zoom(1.25)), true);
  assert.equal(await send('set_font_size_level:{"fontSizeLevel":4,"fontSizeRequestId":"request-2"}'), true);
  assert.equal(state.get('ccg.chat_zoom'), 1.25);
  assert.equal(state.get('ccg.font_size_level'), 4);
  const snapshot = [...state];
  for (const payload of [zoom(0.25), zoom(2.1), zoom('1.1'), 'set_chat_zoom:{"chatZoom":1}',
    'set_font_size_level:{"fontSizeLevel":1.5,"fontSizeRequestId":"r"}', 'set_chat_zoom:{}']) {
    assert.equal(await send(payload), false);
  }
  await bridge.handleWebviewMessage({ type:'bridge', epoch:1, revision:1, payload:zoom(1.5) }, webview);
  assert.equal(await send(zoom(1.3), 99), false);
  assert.deepEqual([...state], snapshot);
});

test('a Webview reload receives current display preferences even if it reuses old HTML', async t => {
  const { send, messages, bridge, webview } = await preview(t);
  assert.equal(await send('set_chat_zoom:{"chatZoom":1.25,"chatZoomRequestId":"zoom"}'), true);
  assert.equal(await send('set_font_size_level:{"fontSizeLevel":3,"fontSizeRequestId":"font"}'), true);
  await bridge.handleWebviewMessage({ type:'page_open', epoch:2 }, webview);
  await bridge.handleWebviewMessage({ type:'bridge', epoch:2, revision:2, payload:'frontend_ready:' }, webview);
  assert.deepEqual(messages.findLast(m => m.type === 'chat_display'),
    { type:'chat_display', epoch:2, chatZoom:1.25, fontSizeLevel:3 });
});

test('notification getters and acknowledgements use the requesting page and preserve unrelated sound options', async t => {
  const {send, state, bridge, messages} = await preview(t);
  state.set('ccg.soundConfig', {selectedSound:'bell', keep:true});
  for (const [key, field] of [
    ['ask_user_question_sound_notification_enabled','askUserQuestionSoundNotificationEnabled'],
    ['system_notification_only_when_unfocused','systemNotificationOnlyWhenUnfocused'],
    ['task_completion_notification_enabled','taskCompletionNotificationEnabled'],
    ['ask_user_question_notification_enabled','askUserQuestionNotificationEnabled'],
    ['sound_only_when_unfocused','onlyWhenUnfocused'], ['sound_notification_enabled','enabled'],
  ]) {
    assert.equal(await send('set_' + key + ':' + JSON.stringify({[field]: true})), true);
    assert.equal(await send('set_' + key + ':' + JSON.stringify({[field]: 'false'})), false);
    assert.equal(await send('get_' + key + ':{"requestId":"read"}'), true);
    assert.deepEqual(messages.filter(m => m.type === 'chat_preference').at(-1),
      {type:'chat_preference', requestId:'read', key, enabled:true, epoch:1});
  }
  assert.deepEqual(state.get('ccg.soundConfig'), {selectedSound:'bell', keep:true, onlyWhenUnfocused:true, enabled:true});
  bridge.context.globalState.update = async () => { throw new Error('sensitive'); };
  assert.equal(await send('set_sound_notification_enabled:{"enabled":false}'), false);
  assert.equal(state.get('ccg.soundConfig').enabled, true);
  assert.ok(!JSON.stringify(messages).includes('sensitive'));
});

test('sound preview uses the stored sound and rejects Webview file paths', async t => {
  const { send, state, bridge } = await preview(t);
  state.set('ccg.soundConfig', {enabled:true, onlyWhenUnfocused:true, selectedSound:'success'});
  const played = [];
  const handler = bridge._dispatcher.handlers.find(entry => entry.supportedEvents.includes('test_sound'));
  handler.context.callbacks.playSound = content => { played.push(JSON.parse(content)); };
  assert.equal(await send('test_sound:{"soundId":"custom","path":"/other.wav"}'), false);
  assert.deepEqual(played, []);
  assert.equal(await send('test_sound:'), true);
  assert.equal(played.length, 1);
  assert.equal(played[0].soundId, 'success');
  assert.equal(state.get('ccg.soundConfig').onlyWhenUnfocused, true);
});

test('a Windows completion plays a synchronous notification and respects the focus preference', () => {
  const calls = [];
  const { registerChatSurface, notifyChat } = loadHost('src/bridge/services/ChatNotifications.ts',
    { window:{ state:{focused:true} } }, { child_process:{ execFile:(...args) => calls.push(args) } });
  const page = {};
  const state = new Map([['ccg.soundConfig', { enabled:true, selectedSound:'success' }]]);
  registerChatSurface(page, state, { current:() => page });
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  try {
    Object.defineProperty(process, 'platform', { value:'win32' });
    notifyChat(page, 'complete');
    state.set('ccg.soundConfig', {enabled:true, onlyWhenUnfocused:true});
    notifyChat(page, 'complete');
  } finally {
    Object.defineProperty(process, 'platform', platform);
  }
  assert.equal(calls.length, 1);
  assert.match(calls[0][1].at(-1), /PlaySync\(\)/);
});

test('local image preview verifies the real workspace and image format, responds only to the original request', async t => {
  const {send, cwd, root, workspace, messages} = await preview(t);
  const other = join(root, 'P-extra');
  mkdirSync(other);
  const png = Buffer.from('89504e470d0a1a0a','hex');
  const good = join(cwd, '图 +.png');
  writeFileSync(good, png);
  writeFileSync(join(other, 'shared.png'), png);
  symlinkSync(other, join(cwd, 'link'));
  writeFileSync(join(cwd, 'fake.png'), 'not an image');
  for (const [path, allowed] of [['图 +.png',true], [pathToFileURL(good).href,true], ['../P-extra/shared.png',false],
    [join(cwd,'link','shared.png'),false], ['fake.png',false], ['file://other/server.png',false]]) {
    const before = messages.filter(m => m.type === 'local_image_preview').length;
    await send('preview_local_image:' + JSON.stringify({requestId:'r1',path}));
    const replies = messages.filter(m => m.type === 'local_image_preview');
    assert.equal(replies.length, before+1);
    const reply = replies.at(-1);
    assert.equal(reply.requestId,'r1');
    assert.equal(reply.src, allowed ? 'data:image/png;base64,' + png.toString('base64') : null);
  }
  workspace.isTrusted = false;
  assert.equal(await send('preview_local_image:' + JSON.stringify({requestId:'r2',path:good})), false);
  assert.ok(!messages.some(m => m.type === 'local_image_preview' && m.requestId === 'r2' && m.src));
});

test('external links reject commands, credentials and invalid URLs before system dispatch', async () => {
  const opened = [];
  const { FileHandler } = loadHost('src/bridge/handlers/FileHandler.ts', {
    Uri:{ parse: url => url },
    env:{ openExternal: async url => { opened.push(url); return true; } },
  });
  const handler = new FileHandler({});
  const visit = content => handler.handle({event:'open_browser_external',content,webview:{postMessage(){}}});
  assert.equal(await visit('https://example.invalid/a+b?q=a+b#section'),true);
  for (const url of ['file:///P/a','javascript:alert(1)','command:run','https://user:pass@example.invalid','https://a\nb']) {
    assert.equal(await visit(url),false);
  }
  assert.deepEqual(opened,['https://example.invalid/a+b?q=a+b#section']);
});

test('focus and sound are independent and delayed notification clicks cannot reveal a replaced chat', async () => {
  const clicks = [], sounds = [], opened = [];
  const window = {
    state: {focused:true},
    showInformationMessage: (_message, action) => new Promise(resolve => clicks.push(() => resolve(action))),
  };
  const { registerChatSurface, notifyChat, chatSurface, revealChat } = loadHost(
    'src/bridge/services/ChatNotifications.ts', {window}, {child_process:{
      execFile: (...args) => { sounds.push(args); },
    }});
  const p = {}, q = {};
  let target = {};
  const state = new Map([
    ['ccg.ask_user_question_sound_notification_enabled',true],
    ['ccg.ask_user_question_notification_enabled',true],
    ['ccg.system_notification_only_when_unfocused',true],
    ['ccg.soundConfig',{onlyWhenUnfocused:false,selectedSound:'bell'}],
  ]);
  const tab = registerChatSurface(p,state,{current:() => target, show:() => opened.push(p), label:() => 'P'});
  registerChatSurface(q,state,{current:() => q, show:() => opened.push(q), label:() => 'Q'});
  assert.equal(chatSurface(p),'P');
  notifyChat(p,'question');
  assert.equal(clicks.length,0);
  assert.equal(sounds.length,1);
  window.state.focused = false;
  notifyChat(p,'approval');
  notifyChat(q,'question');
  assert.equal(clicks.length,2);
  const previous = target;
  target = {};
  clicks[1]();
  clicks[0]();
  await Promise.resolve();
  assert.deepEqual(opened,[q]);
  assert.equal(revealChat(p,previous),false);
  notifyChat(p,'question');
  tab.dispose();
  clicks[2]();
  await Promise.resolve();
  assert.deepEqual(opened,[q]);
  assert.equal(chatSurface(p),undefined);
});

test('relative image references follow the bound working directory inside the project', async t => {
  const { bridge, webview, cwd, send, messages } = await preview(t);
  const nested = join(cwd,'nested');
  mkdirSync(nested);
  bridge._sessions.get(webview).cwd = nested;
  writeFileSync(join(nested,'plot.png'), Buffer.from('89504e470d0a1a0a','hex'));
  await send('preview_local_image:{"requestId":"nested","path":"plot.png"}');
  assert.ok(messages.findLast(m=>m.type==='local_image_preview').src);
});
