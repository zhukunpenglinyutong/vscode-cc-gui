#!/usr/bin/env node
// Development-only stdio peer for the installed VSIX. No credentials, subprocesses or network.
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');
const { realpathSync } = require('node:fs');
const { join } = require('node:path');
const catalog = require('./native-catalog.cjs');
const home = process.env.HOME;
if (!home || process.env.CODEX_HOME !== join(home,'.codex') || !process.env.CCGUI_OFFLINE_PREVIEW) process.exit(1);
if (process.argv.includes('--version')) {
  console.log('codex-cli ' + (process.env.CCGUI_OFFLINE_PREVIEW === 'legacy' ? '0.146.0' : '0.163.0'));
  process.exit(0);
}
// Exercise the older CLI's text fallback without waiting for schema input.
if (process.argv.includes('generate-json-schema')) process.exit(1);
const cwd = realpathSync(process.cwd());
if (cwd !== join(home,'../P') || !process.argv.includes('app-server')) process.exit(1);
const history = require('./native-history.cjs')(home, cwd);
const send = value => console.log(JSON.stringify(value));
let threadId, turnId;
const notify = (method, params) => send({ method, params: { threadId, turnId, ...params } });
function complete(text, status = 'completed', inserted) {
  history.complete(text, status, inserted);
  if (text) {
    const itemId = randomUUID();
    notify('item/agentMessage/delta', {itemId, delta:text});
    notify('item/completed', {item:{id:itemId,type:'agentMessage', text}});
  }
  notify('turn/completed', {turn:{id:turnId,status}});
}
const modes = require('./native-modes.cjs')(cwd, send, notify, complete);
const questions = require('./native-questions.cjs')(send,notify,complete);
createInterface({input:process.stdin}).on('line', line => {
  const frame = JSON.parse(line);
  const { id, method, params = {} } = frame;
  if (id === undefined || modes.reply(frame)) return;
  if (questions.reply(JSON.parse(line))) return;
  const result = result => send({id,result});
  if (method === 'thread/turns/list' && modes.plan() && params.threadId === threadId) {
    return result({ data: [modes.plan()], nextCursor: null });
  }
  if (history.handle(method, params, result)) return;
  if (method === 'initialize') return result({userAgent:'codex-cli/0.163.0'});
  if (catalog(method, cwd, result, error => send({ id, error }), params)) return;
  if (method === 'config/read') return result({config:{model:'gpt-5.4'}});
  if (method === 'thread/start' || method === 'thread/resume') {
    threadId = params.threadId || randomUUID();
    const settings = {cwd, model:params.model || 'gpt-5.4', modelProvider:'openai',
      approvalPolicy:params.approvalPolicy || 'on-request', approvalsReviewer:params.approvalsReviewer || 'user',
      sandbox:{type: params.sandbox === 'workspace-write' ? 'workspaceWrite' :
        params.sandbox === 'danger-full-access' ? 'dangerFullAccess' : 'readOnly'}};
    return result({...settings, thread:{...settings,id:threadId, status:{type:'idle'}}});
  }
  if (method === 'thread/settings/update') {
    result({});
    return notify('thread/settings/updated',{...params,settings:params.settings || params});
  }
  if (method === 'turn/steer') {
    if (params.expectedTurnId !== turnId || params.threadId !== threadId) throw Error('wrong target');
    const clientId = params.clientUserMessageId;
    if (clientId === 'rpc-refused') return send({ id, error:{ code:-32602, message:'Turn no longer active' } });
    if (clientId === 'uncertain') return result({ turnId: 'other-turn' });
    result({ turnId });
    const item = { id: randomUUID(), type: 'userMessage', clientId, content: params.input };
    notify('item/completed', { item });
    return complete('Inserted', 'completed', item);
  }
  if (method === 'turn/interrupt') {
    modes.cancel();
    result({});
    return complete('', 'interrupted');
  }
  if (['turn/start', 'review/start', 'thread/compact/start'].includes(method)) {
    const text = params.input?.find(entry => entry.type === 'text')?.text || '';
    turnId = randomUUID();
    history.begin(threadId, turnId, text);
    const turn = {id:turnId,status:'inProgress'};
    result({turn});
    notify('turn/started',{turn});
    if (method === 'turn/start') {
      const { collaborationMode, approvalsReviewer, approvalPolicy, sandboxPolicy } = params;
      notify('thread/settings/updated', { threadSettings: { collaborationMode, approvalsReviewer, approvalPolicy, sandboxPolicy } });
    }
    if (text.endsWith('verify-context')) {
      const ok = text.includes('Referenced file: "one.js"') && text.includes('const value = 1;')
        && text.includes('two.js#L1') && text.split('SELECTION_MARKER').length === 2 && !text.includes('FOREIGN_CONTEXT');
      return complete(ok ? 'context verified' : 'invalid context');
    }
    if (modes.start(method, params, text, threadId, turnId)) return;
    if (questions.start(text,threadId,turnId)) return;
    if (/crash/.test(text)) process.exit(1);
    if (/hold/.test(text)) return notify('item/agentMessage/delta',{itemId:randomUUID(),delta:'等待停止'});
    return complete('Codex 离线回复 ' + (process.env.CODEX_API_KEY === 'demo-only' ? 'Demo ' : '') + threadId.slice(0,8));
  }
  result({});
});
