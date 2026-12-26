import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join, sep } from 'node:path';
import { installCliHistoryF } from './cli-history-f.mjs';

const commands = {
  GROK_CLI_PATH:'grok', ZCODE_CLI_PATH:'zcode.cjs', KIMI_BIN:'kimi', OPENCODE_BIN:'opencode',
  PI_BIN:'pi', OMP_BIN:'omp', DSH_BIN:'dsh', MINIMAX_BIN:'mcode', GEMINI_BIN:'agy',
};

export function installCliF(home, workspace, legacy = false) {
  const root = realpathSync(dirname(home));
  if (realpathSync(home) !== join(root,'home') || !realpathSync(workspace).startsWith(root + sep)) {
    throw new Error('A disposable CLI profile is required');
  }
  const env = { CCGUI_OFFLINE:'1', ...installCliHistoryF(home,workspace,legacy), DSH_WIRE:'legacy' };
  const bin = join(home,'offline cli');
  mkdirSync(bin, { recursive:true });
  for (const [key, name] of Object.entries(commands)) {
    const path = join(bin, legacy && name === 'mcode' ? 'minimax' : name);
    copyFileSync(new URL('./offline-cli.cjs',import.meta.url), path);
    chmodSync(path,0o700);
    env[key] = path;
  }
  env.GROK_BIN = env.GROK_CLI_PATH;
  env.CCGUI_AGY_VERSION = legacy ? '1.1.14' : '1.5.22';
  writeFileSync(join(home,'.kimi-code/config.toml'), 'default_model = "offline"\n[models."offline"]\ndisplay_name = "Offline"\n');
  return env;
}

// The legacy host broadcasts its event stream. The real adapter must select
// the right session, including when two panels receive the same frames.
export async function startDshF(home, workspace) {
  const sockets = new Set();
  const id = 'dsh-' + createHash('sha256').update(workspace).digest('hex').slice(0,12);
  const events = [
    {type:'user/message',data:{message:{content:[{type:'text',text:'phase-f DSH'}]}}},
    {type:'assistant/chunk',data:{chunk:{type:'text-delta',text:'DSH offline response'}}},
    {type:'turn/end',data:{reason:{kind:'completed'}}},
  ];
  const emit = (sessionId,event) => {
    const bytes = Buffer.from(JSON.stringify({type:'session/event',sessionId,event}));
    const frame = Buffer.concat([Buffer.from([129,126,bytes.length >> 8,bytes.length & 255]),bytes]);
    for (const socket of sockets) socket.write(frame);
  };
  const cancelled = [], prompts = [];
  const handlers = {
    'host.describe':()=>({version:'0.1.0',provider:'offline',model:'sample'}),
    'llm.models':()=>({groups:[{id:'offline',models:[{id:'sample'}]}]}),
    'session.list':()=>({items:[{sessionId:id,cwd:workspace,updatedAt:Date.now(),projections:{values:{title:'phase-f DSH'}}}]}),
    'session.history':()=>({events,sessionId:id,cwd:workspace}),
    'workspace.create':()=>({workspace:{workspaceId:'local'}}),
    'session.create':({sessionId})=>({sessionId:sessionId || randomUUID()}),
    'session.prompt':({sessionId,content})=>{
      prompts.push(sessionId);
      if (!JSON.stringify(content).includes('quiet')) emit(sessionId,events[1]);
      if (!JSON.stringify(content).includes('hold')) emit(sessionId,events[2]);
      return {accepted:true};
    },
    'session.cancel':({sessionId})=>{cancelled.push(sessionId);return {};},
  };
  const server = createServer(async (req,res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    try {
      const {method,payload,rpcId} = JSON.parse(input);
      const value = Object.hasOwn(handlers,method) ? handlers[method](payload) : {};
      res.end(JSON.stringify({type:'server-response',rpcId,result:{ok:true,value}}));
    } catch { res.writeHead(400).end(); }
  });
  server.on('upgrade',(req,socket)=>{
    const key = createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+key+'\r\n\r\n');
    sockets.add(socket);
    socket.on('error',()=>socket.destroy());
    socket.on('close',()=>sockets.delete(socket));
    socket.on('end',()=>socket.end());
    socket.resume();
  });
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  const config = join(home,'.codemoss/config.json');
  const dsh = {host:'127.0.0.1',port:server.address().port,autoStart:false};
  writeFileSync(config,JSON.stringify({...JSON.parse(readFileSync(config,'utf8')),dsh}));
  const close = async () => {
    for (const socket of sockets) socket.destroy();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  };
  close.cancelled = cancelled;
  close.prompts = prompts;
  return close;
}
