import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { win32 } from 'node:path';
import { resolveCliSpawn } from '../ai-bridge/utils/cli-path.js';
import { shouldUseStdinPrompt, buildMiniMaxArgs } from '../ai-bridge/services/minimax/message-service.js';
import { buildOpenCodeArgs } from '../ai-bridge/services/opencode/message-service.js';
import { buildPiArgs } from '../ai-bridge/services/pi/message-service.js';

test('simulated Windows npm shims under a spaced path preserve Pi/OpenCode argv and MiniMax stdin',t=>{
  const bin = 'C:/Program Files/Node CLI/';
  const shim = win32.normalize(bin+'tool.cmd');
  const entry = win32.normalize(bin+'node_modules/tool/cli.js');
  const script = [
    '@ECHO off',
    'SET "_prog=node"',
    '"%_prog%" "%dp0%\\node_modules\\tool\\cli.js" %*',
  ].join('\r\n');
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports();});
  t.mock.method(fs,'readFileSync',file=>{assert.equal(file,shim);return script;});
  t.mock.method(fs,'existsSync',file=>file===entry);
  syncBuiltinESMExports();
  const message = 'line one 75%\r\n中文 & test';
  for (const build of [buildPiArgs,buildOpenCodeArgs]) {
    const args = build({message,sessionId:'older'});
    const command = resolveCliSpawn(shim,args,{env:{PATH:''}},true);
    assert.equal(command.file,'node');
    assert.equal(command.options.shell,false);
    assert.deepEqual(command.args,[entry,...args]);
    assert.ok(command.args.includes(message));
  }
  const promptViaStdin = shouldUseStdinPrompt(message,'win32');
  assert.equal(promptViaStdin,true);
  const args = buildMiniMaxArgs({message,promptViaStdin,imagePaths:[],cwd:'C:/work space'});
  assert.ok(!args.includes(message));
  assert.equal(args[args.indexOf('--input')+1],'-');
});
