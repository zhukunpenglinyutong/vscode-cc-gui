#!/usr/bin/env node
// Synthetic CLI boundary. Only anonymous metadata goes to the fixture log.
const { createHash, randomUUID } = require('node:crypto');
const { appendFileSync, existsSync } = require('node:fs');
const { basename, join } = require('node:path');
const readline = require('node:readline');
if (process.env.CCGUI_OFFLINE !== '1') process.exit(2);
const binary = basename(process.argv[1]).replace('.cjs','');
const args = process.argv.slice(2);
const flag = name => args.includes(name) ? args[args.indexOf(name)+1] : '';
const emit = msg => process.stdout.write(JSON.stringify(msg)+'\n');
const record = data => appendFileSync(join(process.env.HOME,'fixture.jsonl'), JSON.stringify({binary,...data})+'\n');
const versions = {grok:'1.0.1', zcode:'0.18.0', kimi:'1.8.0', opencode:'1.18.32', pi:'0.71.0',
  omp:'15.0.1', dsh:'0.1.0', minimax:'0.7.5', mcode:'0.7.5', agy:process.env.CCGUI_AGY_VERSION};
if (args.includes('--version') || args.includes('-v')) return console.log(versions[binary]);
if (args.includes('--help')) return console.log('Antigravity CLI --conversation --effort --sandbox models');
if (binary === 'agy' && args.join(' ') === 'usage --json') {
  record({op:'usage'});
  if (existsSync(join(process.env.HOME, 'login-required'))) return emit({status:'ERROR', code:'UNAUTHENTICATED'});
  return emit({status:'SUCCESS',command:{name:'usage',data:{groups:[
    {buckets:[{id:'gemini-5h',remaining_fraction:0.42}]},
  ]}}});
}
if (args[0] === 'models') {
  if (binary === 'omp') return emit({models:[{selector:'offline/sample',input:['image']}]});
  return console.log(binary === 'agy' ? 'gemini-3.7-flash-high\tOffline' : 'offline/sample');
}
if (args.includes('--list-models')) return console.log('provider model context max-out thinking images\noffline sample 128K 16K yes yes');
if (binary === 'omp' && args[0] === 'config') return emit({value:{default:'offline/sample'}});
if (binary === 'omp' && args[0] === 'usage') return emit({ reports:[{provider:'offline',limits:[
  {window:{id:'5h'},amount:{usedFraction:0.37}},
]}]});
if (binary === 'dsh') process.exit(2); // Only the isolated HTTP fixture owns this host.
let sessionId = flag('--session') || flag('--resume') || randomUUID();
const answer = binary+' offline response';
const usage = {inputTokens:12, outputTokens:6};
const digest = text => createHash('sha256').update(String(text)).digest('hex').slice(0,12);
const lines = callback => readline.createInterface({input:process.stdin}).on('line',text=>callback(JSON.parse(text)));
const stream = delta => emit({type:'message_update',assistantMessageEvent:{type:'text_delta',delta}});
const reply = (id,result) => emit({jsonrpc:'2.0',id,result});
const rpcError = id => emit({jsonrpc:'2.0',id,error:{code:-32000,message:'synthetic CLI failure'}});
const marker = (text,extra={}) => record({op:'prompt',sessionId,mode:flag('--approval-mode'),
  multiline:text.includes('\n'),...extra});

if (binary === 'grok' || binary === 'agy') {
  if (binary === 'agy' && !args.includes('acp')) {
    record({op:'print',sandbox:args.includes('--sandbox')});
    process.exit(1);
  }
  let promptId, mode, turnId;
  const update = update => emit({jsonrpc:'2.0',method:'session/update',params:{sessionId,update}});
  const complete = () => reply(promptId,{stopReason:'end_turn',usage});
  return lines(({id,method,params={},result})=>{
    if (id === 9001 || id === 9002) {
      record({op:'dialog',accepted:result?.outcome==='accepted',option:result?.outcome?.optionId});
      return complete();
    }
    if (method === 'initialize') {
      if (args.includes('--sandbox') && process.env.CCGUI_FAIL_SANDBOX) return rpcError(id);
      return reply(id,{protocolVersion:1,authMethods:[{id:'cached_token'}],agentCapabilities:{loadSession:true}});
    }
    if (method === '_x.ai/billing') return reply(id,{config:{creditUsagePercent:27}});
    if (binary === 'grok' && method === 'session/load') record({op:'resume',sessionId:params.sessionId});
    if (binary === 'grok' && method === 'session/set_model' && params.modelId === 'unavailable') return rpcError(id);
    if (method === 'session/load' || method === 'session/new') {
      sessionId = params.sessionId || sessionId;
      return reply(id,{sessionId});
    }
    if (method === 'session/set_mode') mode = params.modeId;
    if (method === 'session/cancel') return complete();
    if (method !== 'session/prompt') return reply(id,{});
    const text = params.prompt.map(item=>item.text || '').join(' ');
    promptId = id;
    if (text.startsWith('/always-approve ')) return complete();
    if (binary === 'grok' && turnId) update({sessionUpdate:'agent_message_chunk',turnId,content:{type:'text',text:'late-frame'}});
    turnId = randomUUID();
    marker(text,{mode,sandbox:args.includes('--sandbox'),image:params.prompt.some(b=>b.type === 'image')});
    update({sessionUpdate:'agent_message_chunk',turnId,content:{type:'text',text:answer}});
    if (binary === 'agy' && text.trim().endsWith('agent')) {
      const call = {toolCallId:randomUUID(),name:'invoke_subagent',rawInput:{Role:'Reviewer',TypeName:'research',Prompt:'Check'}};
      update({...call,sessionUpdate:'tool_call',status:'in_progress'});
      update({...call,sessionUpdate:'tool_call_update',status:'completed',rawOutput:'subagent result'});
    }
    if (text.trim().endsWith('hold')) return;
    if (text.trim().endsWith('crash')) return process.exit(3);
    if (text.trim().endsWith('approve')) return emit({jsonrpc:'2.0',id:9001,method:'session/request_permission',params:{
      sessionId,toolCall:{toolCallId:randomUUID(),title:'Offline CLI',kind:'execute',rawInput:{command:'echo test'}},
      options:[{kind:'allow_once',optionId:'yes',name:'Allow'},{kind:'reject_once',optionId:'no',name:'Deny'}],
    }});
    if (binary === 'grok' && text.trim().endsWith('ask')) return emit({jsonrpc:'2.0',id:9002,method:'_x.ai/ask_user_question',
      params:{sessionId,toolCallId:randomUUID(),questions:[{id:'q',question:'Offline?',options:[{label:'Yes'}]}]}});
    complete();
  });
}
if (binary === 'zcode') {
  let turnId;
  const event = (type,payload={},key=turnId) => emit({method:'session/event',params:{type,payload,turnId:key,sessionId}});
  return lines(({id,method,params={},result})=>{
    if (id === 'approve') {
      record({op:'zcode-decision',decision:result?.decision});
      return event('turn.completed',{usage});
    }
    if (method === 'session/list') {
      const cwd = params.workspace.workspacePath;
      return reply(id,{sessions:[{sessionId:'sess_'+digest(cwd),title:'phase-f ZCode',cwd,workspace:params.workspace,
        createdAt:Date.now(),updatedAt:Date.now(),messageCount:2,model:'sample'}]});
    }
    if (method === 'session/messages') return reply(id,{messages:['user','assistant'].map((role,i)=>({
      info:{id:'row'+i,role,time:{created:Date.now()}},parts:[{type:'text',text:i ? answer : 'phase-f ZCode'}],
    }))});
    if (method === 'session/create') return reply(id,{sessionId});
    if (method === 'session/resume') sessionId = params.sessionId;
    if (method === 'session/send' && params.content.includes('auth-fail')) return rpcError(id);
    reply(id,{});
    if (method === 'v4/command' || method === 'session/stop') return event('turn.failed');
    if (method !== 'session/send') return;
    marker(params.content,{image:!!params.attachments?.length});
    const prior = turnId;
    turnId = randomUUID();
    event('turn.started');
    if (prior) {
      event('model.streaming',{kind:'text_delta',delta:'late-frame'},prior);
      event('turn.completed',{},prior);
    }
    event('model.streaming',{kind:'text_delta',delta:answer});
    if (params.content.includes('approve')) return emit({id:'approve',method:'interaction/requestPermission',
      params:{sessionId,turnId,toolName:'Offline tool',requestId:randomUUID(),input:{command:'echo offline'}}});
    if (!params.content.includes('hold')) event('turn.completed',{usage});
  });
}
if (binary === 'omp') {
  emit({type:'ready'});
  let promptId;
  const finish = () => emit({type:'prompt_result',id:promptId,status:'completed'});
  return lines(frame=>{
    if (frame.type === 'extension_ui_response') {
      record({op:'form',fields:Object.keys(frame.data || {})});
      return finish();
    }
    emit({type:'response',id:frame.id,success:true,data:{sessionId}});
    if (frame.type === 'abort') return finish();
    if (frame.type !== 'prompt') return;
    promptId = frame.id;
    emit({type:'agent_start'});
    marker(frame.message,{image:!!frame.images?.length});
    if (!frame.message.includes('form')) stream(answer);
    if (frame.message.includes('hold')) return;
    if (frame.message.includes('form')) return emit({type:'extension_ui_request',method:'form',id:'form',
      html:'<form><label>Name<input name="name" required></label><label>City<input name="city" required></label></form>'});
    finish();
  });
}
const fileIndex = args.findIndex(arg=>arg === '-f' || arg === '--file');
const text = flag('--prompt') || (binary === 'opencode' && fileIndex > 0 ? args[fileIndex-1] : args.at(-1)) || '';
marker(text,{image:fileIndex > 0 || /\.png/.test(text)});
if (binary === 'kimi') {
  emit({role:'meta',type:'session.resume_hint',session_id:sessionId});
  emit({role:'assistant',content:answer});
} else if (binary === 'opencode') {
  emit({type:'reasoning',sessionID:sessionId,part:{type:'reasoning',text:'offline thinking'}});
  emit({type:'text',sessionID:sessionId,part:{type:'text',text:answer}});
} else if (binary === 'pi') {
  emit({type:'session',id:sessionId});
  stream(answer);
} else if (binary === 'minimax' || binary === 'mcode') {
  emit({type:'exec.started',sessionId});
  emit({type:'item.completed',item:{id:'answer',type:'agent_message',content:answer}});
  if (!text.trim().endsWith('hold')) emit({type:'exec.completed',result:{type:'exec.result',sessionId,status:'succeeded',output:answer}});
}
if (text.trim().endsWith('hold')) setInterval(()=>{},1000);
if (text.trim().endsWith('crash')) process.exitCode = 3;
