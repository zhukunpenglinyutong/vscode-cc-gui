// Only called after creating F's isolated profile. Uses the local Node 24 test runtime.
import { basename, dirname, join } from 'node:path';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { database } from './cli-history-f.mjs';

export function seedSettings(home,workspace,center=false) {
  const root=dirname(home);
  if (!basename(root).startsWith('ccgui-repair-') || home!==join(root,'home') || workspace!==join(root,'P')
      || ![home,workspace,join(home,'.claude'),join(home,'.codex')].every(dir=>realpathSync(dir)===dir)) {
    throw new Error('Expected a new disposable test profile');
  }
  const timestamp=new Date().toISOString();
  const file=(name,data)=>{
    const target=join(root,name);
    mkdirSync(dirname(target),{recursive:true});
    if(realpathSync(dirname(target))!==dirname(target)) throw new Error('Unsafe fixture directory');
    writeFileSync(target,typeof data==='string'?data:JSON.stringify(data,null,2),{flag:'wx',mode:0o600});
  };
  if (center) {
    file('P/.codemoss/prompt.json',{prompts:{example:{name:'G+ prompt',content:'Summarize this example.'}},keep:true});
    file('home/.codemoss/agent.json',{agents:{sample:{name:'G+ agent',prompt:'Review this example.'}},keep:true});
    file('P/.claude/skills/demo/SKILL.md','---\nname: demo\ndescription: G+ offline sample\n---\nDescribe the sample.\n');
    file('P/review-skill.md','---\nname: review-skill\ndescription: Local import example\n---\nList the changes.\n');
  }
  const lines=(...rows)=>rows.map(row=>JSON.stringify({timestamp,...row})+'\n').join('');
  const hooks={PreToolUse:[{matcher:'Bash',hooks:['offline-first','offline-second'].map(command=>({type:'command',command}))}]};
  file('P/.claude/settings.json',{other:1,hooks});
  file('P/.claude/settings.local.json',{hooks:{}});
  file('P/.codex/hooks.json',{hooks});
  const imported={env:{ANTHROPIC_AUTH_TOKEN:'synthetic',ANTHROPIC_BASE_URL:'http://127.0.0.1:1'}};
  file('P/ccgui-claude.json',{format:'ccgui-provider-backup',version:1,engine:'claude',encrypted:false,payload:{providers:[
    {name:'demo-import',settingsConfig:imported},
    {name:'Demo Claude',settingsConfig:{env:{...imported.env,ANTHROPIC_BASE_URL:'http://127.0.0.1:2'}}},
    {name:'demo-copy',settingsConfig:imported},
  ]}});
  database(workspace,'cc-switch.db',
    'CREATE TABLE providers(id TEXT,name TEXT,app_type TEXT,settings_config TEXT)', db=>{
      db.prepare('INSERT INTO providers VALUES (?,?,?,?)').run('sample','Imported Codex','codex',JSON.stringify({
        auth:{OPENAI_API_KEY:'synthetic'},config:'model="demo-g"\nopenai_base_url="http://127.0.0.1:1/v1"\n',
      }));
    });
  const assistant=(id,input_tokens,output_tokens)=>({type:'assistant',message:{id,model:'claude-sonnet-4-6',usage:{input_tokens,output_tokens}}});
  const first=assistant('g1',100,20);
  file('home/.claude/projects/usage-g/sample.jsonl',lines(first,first,assistant('g2',30,5)));
  const snapshot=input_tokens=>({type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{
    input_tokens,cached_input_tokens:10,output_tokens:10}}}});
  const codex=lines({type:'session_meta',payload:{id:'g',model:'gpt-5.4'}},snapshot(40),snapshot(50));
  for(const dir of ['sessions','archived_sessions']) file('home/.codex/'+dir+'/rollout-g.jsonl',codex);
  file('home/.gemini/tmp/g/chats/session-g.json',{messages:[8,10,0,4].map((input,i)=>({
    timestamp,type:'gemini',id:'g'+i,model:'gemini-unknown',tokens:{input},
  }))});
  file('home/.gemini/antigravity/brain/g/.system_generated/logs/transcript.jsonl',
    lines({type:'PLANNER_RESPONSE',usage:{input_tokens:10,output_tokens:20}}));
  file('home/.dsh/sessions/p/g/session.v2.jsonl',lines({type:'assistant/message',data:{message:{id:'g'},
    usage:{inputTokens:10,outputTokens:5,cacheReadTokens:2,cacheWriteTokens:3,reasoningTokens:4}}}));
  file('home/.local/share/opencode/storage/message/g/msg_g.json',{id:'g',timestamp,role:'assistant',
    tokens:{input:1,output:2,cache:{read:4,write:5},reasoning:3}});
}
