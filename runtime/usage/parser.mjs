// Derived from v0.7 UsageParser / UsageCache and TokenTracker (see adjacent MIT notice).
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export const sources = ['Codex','Claude','Antigravity','DSH','Gemini','OpenCode'];
export const hash = value => createHash('sha256').update(value).digest('hex').slice(0,32);
const secret = /sk-|key|token|secret|password|ghp_|github_pat_|eyJ|[a-z0-9]{28}/i;
const prices = JSON.parse(readFileSync(new URL('./prices.json',import.meta.url),'utf8'));
const premium = new Set(['gpt-5.6-sol','gpt-6-astra','gpt-6-sol','gpt-6.1-sol','gpt-6.1-terra',
  'gpt-6.2-astra','gpt-6.2-sol','gpt-6.3-astra','gpt-6.3-astra-healthcare','gpt-6.1-terra-healthcare','gpt-6-luna-healthcare']);
const timed = new Set(['deepseek-v4-flash','deepseek-v4.1-flash','deepseek-flash','deepseek-v4-pro']);
const string = v => typeof v === 'string' && v.length <= 2048 ? v : '';
export function num(v) {
  const n=typeof v==='string' && /^\d{1,12}$/.test(v) ? Number(v) : v;
  return Number.isSafeInteger(n) && n>0 && n<1e12 ? n : 0;
}
const sum = t => t.reduce((n,v)=>n+v,0);
const zero = [0,0,0,0,0];
const minus = (a,b) => a.map((v,i)=>Math.max(0,v-b[i]));

export function modelName(raw) {
  const name = string(raw).split('/').pop().toLowerCase().replace(/@(\d{8})$/,'-$1')
    .replace(/^(?:[a-z-]+\.)?anthropic\.|-v\d+:\d+$|\[\w+\]$|-(?:minimal|low|medium|high|xhigh)$/g,'');
  return /^(gpt|o[134]|claude|gemini|deepseek|qwen|glm|grok|kimi|minimax|mistral|llama|sonnet|opus|haiku)[a-z0-9._-]{0,72}$/.test(name)
    && !secret.test(name) ? name : '';
}
export function projectName(raw) {
  const path = string(raw).replaceAll('\\','/').replace(/\/+$/,'');
  if (!path) return '';
  const label = path.split('/').pop();
  return /^[\p{L}\p{N}._ -]{1,64}$/u.test(label) && !secret.test(label) && !/^(.:)?\/(users|home)\/[^/]+$/i.test(path)
    ? label : '#' + hash(path).slice(0,8);
}

export function cost(model,t,hour) {
  if (!sum(t)) return 0;
  const key = model.replace(/-\d{8}$/,'');
  const rates = prices[key];
  if (!Array.isArray(rates)) return null;
  const long = premium.has(key) && t[0]+t[2]+t[3]>272000;
  let total = 0;
  for (const [i,count] of [t[0],t[1]+t[4],t[2],t[3]].entries()) {
    if (!count) continue;
    if (!Number.isFinite(rates[i])) return null;
    total += count*rates[i]*(long ? (i===1 ? 1.5 : 2) : 1);
  }
  if (timed.has(key) && !(hour>=1 && hour<4 || hour>=6 && hour<10)) total *= .5;
  return total/1e6;
}

// Token vectors always contain disjoint input, output, cache read, cache creation and reasoning.
function usage(u,codex=false) {
  const input=num(u?.input_tokens), output=num(u?.output_tokens);
  const read=num(codex ? u?.cached_input_tokens : u?.cache_read_input_tokens);
  const write=Math.max(num(u?.cache_creation_input_tokens),num(u?.cache_write_input_tokens));
  const detail=u?.output_tokens_details;
  const thinking=Math.min(output,codex ? num(u?.reasoning_output_tokens)
    : Math.max(num(detail?.thinking_tokens),num(detail?.reasoning_tokens)));
  return [codex ? Math.max(0,input-read-write) : input,output-thinking,read,write,thinking];
}

function delta(state,total,last=zero) {
  if (!sum(total)) return last;
  const heads=state.heads;
  const prior=heads.at(-1) || zero;
  const match=target=>heads.findIndex(v=>v.every((n,i)=>target[i]===n));
  const duplicate=match(total);
  const replace=duplicate>=0 ? duplicate : sum(last) ? match(minus(total,last)) : heads.length-1;
  if (replace>=0) heads.splice(replace,1);
  heads.push(total);
  if (heads.length>32) heads.shift();
  if (duplicate>=0) return zero;
  return sum(last) ? last : sum(total)<sum(prior) ? total : minus(total,prior);
}

function codex(m,s) {
  const p=m.payload;
  if (m.type==='session_meta' && string(p?.id)) s.session=hash(p.id);
  if (m.type!=='event_msg') return;
  if (p?.type==='user_message') return {chat:true,id:p.turn_id ?? m.turn_id ?? m.id};
  if (p?.type!=='token_count') return;
  const u=p.info?.total_token_usage, last=p.info?.last_token_usage;
  const total=usage(u,true);
  if (!sum(total) && (u?.input_tokens===0 || u?.input_tokens==='0')) { s.heads=[]; return; }
  const tokens=delta(s,total,usage(last,true));
  return {tokens,id:s.session+':'+m.timestamp+':'+total+':'+tokens,
    known:(last?.reasoning_output_tokens ?? u?.reasoning_output_tokens)!=null};
}

function dsh(m,s) {
  const d=m.data;
  if (['session','session/start'].includes(m.type)) {
    s.session=hash(string(m.id ?? d?.id ?? d?.sessionId));
    s.seedLength=Math.max(num(m.seedLength),num(d?.seedLength));
    s.seeded=!s.seedLength && (m.isSeeded ?? d?.isSeeded)===true;
  }
  if (m.type==='session/end-seed' && d?.inherited===true) s.seeded=false;
  if (s.seeded || num(m.seq)<s.seedLength) return;
  const id=d?.message?.id ?? d?.id ?? m.id ?? (Number.isSafeInteger(m.seq) ? s.session+':'+m.seq : undefined);
  if (['user/message','message/user'].includes(m.type)) return {chat:true,id};
  if (!['assistant/message','message/assistant'].includes(m.type)) return;
  const u=d?.usage ?? m.usage;
  return {id,tokens:[num(u?.inputTokens),num(u?.outputTokens),num(u?.cacheReadTokens),
    num(u?.cacheWriteTokens),num(u?.reasoningTokens)],known:u?.reasoningTokens!=null};
}

function measure(source,m,s,subagent) {
  const t=m.tokens;
  switch(source) {
    case 'Codex': return codex(m,s);
    case 'DSH': return dsh(m,s);
    case 'Claude': {
      const content=m.message?.content;
      if (!subagent && m.type==='user' && !m.isMeta && (typeof content==='string'
        || Array.isArray(content) && content.some(v=>v?.type==='text'))) return {chat:true};
      if (m.type==='assistant' || m.message?.role==='assistant') {
        const detailUsage=m.message?.usage;
        const u=detailUsage?.input_tokens!=null || detailUsage?.output_tokens!=null ? detailUsage : m.usage ?? detailUsage;
        const detail=u?.output_tokens_details;
        return {tokens:usage(u),known:(detail?.thinking_tokens ?? detail?.reasoning_tokens)!=null};
      }
      return;
    }
    case 'Gemini': {
      if (m.type==='user') return {chat:true};
      if (!t) return;
      const read=num(t.cached), out=num(t.output)+num(t.tool), think=num(t.thoughts);
      let input=num(t.input);
      if (num(t.total)===input+out+think) input=Math.max(0,input-read);
      if (!input && !read && !out && !think && (t.input===0 || t.input==='0')) s.heads=[];
      return {tokens:delta(s,[input,out,read,0,think]),known:t.thoughts!=null};
    }
    case 'OpenCode':
      if (m.role==='user') return {chat:true};
      if (m.role==='assistant') return {tokens:[num(t?.input),num(t?.output),num(t?.cache?.read),
        num(t?.cache?.write),num(t?.reasoning)],known:t?.reasoning!=null};
      return;
    case 'Antigravity':
      if (m.type==='USER_INPUT') return {chat:true};
      if (m.type==='PLANNER_RESPONSE') return {tokens:usage(m.usage)};
  }
}

export function initialState() {
  return {heads:[],model:'',project:'',session:'',seedLength:0,seeded:false};
}

export function parseRow(source,m,s,subagent) {
  if (!m || typeof m!=='object' || Array.isArray(m)) return;
  const p=m.payload, d=m.data;
  const cwd=m.cwd ?? p?.cwd ?? d?.cwd ?? m.path?.cwd;
  if (cwd || source==='OpenCode') s.project=projectName(cwd);
  const model=m.message?.model ?? p?.model ?? p?.model_name ?? p?.collaboration_mode?.settings?.model
    ?? d?.message?.source?.model ?? d?.model ?? d?.header?.config?.model ?? m.model ?? m.modelID
    ?? p?.base_instructions?.provenance?.model;
  if (source==='OpenCode' || source==='Claude' && m.type==='assistant' ||
    model && (source!=='Codex' || ['turn_context','session_meta'].includes(m.type) || p?.type==='token_count')) {
    s.model=modelName(model);
  }
  const raw=m.timestamp ?? m.time?.created ?? m.time ?? d?.time ?? d?.timestamp ?? m.created_at;
  const time=typeof raw==='string' && raw.includes('T') ? Date.parse(raw) : Number(typeof raw==='string'||typeof raw==='number'?raw:0);
  const result=measure(source,m,s,subagent);
  if (!result) return;
  const {chat=false,tokens=zero,known=false}=result;
  if (!chat && !sum(tokens)) return;
  const id=string(result.id ?? m.message?.id ?? m.uuid ?? m.id ?? m.requestId) || s.session+':'+time+':'+tokens;
  return {id,time,tokens,chat,known:known || chat || tokens[4]>0,model:s.model,project:s.project};
}
