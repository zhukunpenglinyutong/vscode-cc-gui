import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadHost } from './test/load-host.mjs';

function fixture(t) {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'eco-')));
  const project = join(base, 'P');
  const home = join(base, 'home');
  const file = (name, text) => {
    const path = join(base, name);
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, text);
    return path;
  };
  for (const dir of [project, home, join(home, '.claude'), join(home, '.codex')]) fs.mkdirSync(dir);
  const config = file('home/.codemoss/config.json', '{"codex":{"localConfigAuthorized":true}}');
  const workspace = {
    isTrusted: true, workspaceFolders: [{ uri: { scheme: 'file', fsPath: project } }],
    textDocuments: [], getConfiguration: () => ({ inspect: () => ({ globalValue: join(home, '.claude') }) })
  };
  const window = { showWarningMessage: async (_title, _opts, action) => action };
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = join(home, '.codex');
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
    fs.rmSync(base, { recursive: true, force: true });
  });
  const { EcosystemSettingsHandler } = loadHost('src/bridge/handlers/EcosystemSettingsHandler.ts',
    { workspace, window, Uri: { file: fsPath => ({ fsPath, scheme: 'file' }) } }, { os: { homedir: () => home } });
  const host = new EcosystemSettingsHandler({ globalStorageUri: { fsPath: join(base, 'storage') }, globalState: { get: () => undefined } });
  const results = [];
  const view = { postMessage: m => { results.push(m); return Promise.resolve(true); } };
  const binding = { page: { view }, workspace: project, cwd: project, provider: 'claude' };
  let seq = 0;
  const send = async (data, webview = view) => {
    const requestId = 'e' + (++seq);
    await host.handle({
      webview, event: 'ecosystem_settings', content: JSON.stringify({
        tab: 'prompts', scope: 'project', engine: 'claude', action: 'list', ...data, requestId
      })
    }, binding);
    return results.find(r => r.type === 'ecosystem_settings_result' && r.requestId === requestId);
  };
  return { base, home, project, file, config, send, window, workspace, host, view, binding };
}

test('G9 scopes prompt CRUD and preserves unknown keys and concurrent edits', async t => {
  const f = fixture(t);
  const path = f.file('P/.codemoss/prompt.json', '{"keep":42,"prompts":{"old":{"name":"Test","content":"note","unknown":1}}}');
  const state = await f.send({});
  assert.equal(state.rows[0].name, 'Test');
  const write = { action: 'edit', id: 'old', name: 'Edited', body: 'new', version: state.version };
  assert.equal((await f.send({ ...write, scope: 'global' })).error, 'conflict');
  let result = await f.send(write);
  assert.ok(result.success);
  assert.deepEqual(result.rows.map(r => r.name), ['Edited']);
  const read = () => JSON.parse(fs.readFileSync(path, 'utf8'));
  assert.equal(read().keep, 42);
  assert.equal(read().prompts.old.unknown, 1);
  assert.equal((await f.send(write)).error, 'conflict');
  f.window.showWarningMessage = async (_title, _opts, yes) => { fs.writeFileSync(path, '{"manual":true}'); return yes; };
  result = await f.send({ action: 'delete', id: 'old', version: result.version });
  assert.equal(result.success, false);
  assert.deepEqual(read(), { manual: true });
});

test('G9 rejects invalid JSON, links, dirty editors, untrusted workspaces and late confirmations', async t => {
  const f = fixture(t);
  const path = f.file('P/.codemoss/prompt.json', '{');
  assert.equal((await f.send({})).success, false);
  fs.unlinkSync(path);
  fs.symlinkSync(f.config, path);
  assert.equal((await f.send({})).success, false);
  fs.unlinkSync(path);
  fs.writeFileSync(path, '{}');
  const add = async () => f.send({ action: 'add', version: (await f.send({})).version, name: 'Fresh', body: 'value' });
  f.workspace.textDocuments = [{ isDirty: true, uri: { scheme: 'file', fsPath: path } }];
  assert.equal((await add()).success, false);
  f.workspace.textDocuments = [];
  f.window.showWarningMessage = async (_title, _opts, yes) => { f.host.release(f.view); return yes; };
  await add();
  f.workspace.isTrusted = false;
  assert.equal((await f.send({})).success, false);
  assert.equal(fs.readFileSync(path, 'utf8'), '{}');
});

test('G9 agent deletion clears only the matching selection and rejects a stale page', async t => {
  const f = fixture(t);
  const path = f.file('home/.codemoss/agent.json', '{"agents":{"a":{"name":"A","prompt":"review"}},"selectedAgentId":"a","keep":1}');
  const tab = { tab: 'agents', scope: 'global' };
  const { version } = await f.send(tab);
  const data = { ...tab, action: 'delete', id: 'a', version };
  await f.send(data, { postMessage: async () => true });
  assert.ok(JSON.parse(fs.readFileSync(path)).agents.a);
  assert.equal((await f.send(data)).success, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path)), { agents: {}, keep: 1 });
});

test('G9 Claude MCP keeps global and project scopes distinct and never returns credentials', async t => {
  const f = fixture(t);
  const path = f.file('home/.claude/.claude.json', JSON.stringify({
    mcpServers: { example: { command: 'local', env: { TOKEN: 'fixture-secret' } } },
    projects: { [f.project]: { mcpServers: { example: { command: 'only-here' } } } },
  }));
  const list = await f.send({ tab: 'mcp', scope: 'global' });
  assert.equal(list.rows[0].editable, false);
  assert.doesNotMatch(JSON.stringify(list), /fixture-secret/);
  const { version } = await f.send({ tab: 'mcp' });
  const response = await f.send({ tab: 'mcp', version, action: 'delete', id: 'example' });
  assert.equal(response.success, true);
  const config = JSON.parse(fs.readFileSync(path));
  assert.ok(config.mcpServers.example);
  assert.deepEqual(config.projects[f.project].mcpServers, {});
});

test('G9 Codex MCP confirms transport, protects custom fields and refuses revoked config', async t => {
  const f = fixture(t);
  const path = f.file('home/.codex/config.toml', '# keep\n[mcp_servers.a]\ncommand="a"\nenv={KEY="fixture-secret"}\n');
  const tab = { tab: 'mcp', scope: 'global', engine: 'codex' };
  const initial = await f.send(tab);
  assert.doesNotMatch(JSON.stringify(initial), /fixture-secret/);
  const added = await f.send({ ...tab, action: 'add', version: initial.version, name: 'local', body: '{"command":"sample","args":[]}' });
  assert.equal(added.success, true);
  const before = fs.readFileSync(path, 'utf8');
  assert.match(before, /^# keep/);
  assert.match(before, /mcp_servers.local/);
  fs.writeFileSync(f.config, '{}');
  assert.equal((await f.send({ ...tab, version: added.version, action: 'delete', id: 'local' })).success, false);
  assert.equal(fs.readFileSync(path, 'utf8'), before);
});

test('G9 skill edits target only discovered declarations and trash failure has no fallback', async t => {
  const f = fixture(t);
  const text = '---\nname: demo\ndescription: Demo\n---\nSynthetic\n';
  const path = f.file('P/.claude/skills/demo/SKILL.md', text);
  const tab = { tab: 'skills' };
  const state = await f.send(tab);
  assert.equal(state.rows[0].name, 'demo');
  const data = { ...tab, action: 'edit', id: state.rows[0].id, version: state.version, name: 'demo', body: text + 'Edited' };
  assert.equal((await f.send({ ...data, id: '../../other' })).success, false);
  const result = await f.send(data);
  assert.equal(result.success, true);
  f.workspace.fs = { delete: async (_uri, options) => { assert.equal(options.useTrash, true); throw Error('fixture-secret') } };
  const rejected = await f.send({ ...data, action: 'delete', version: result.version });
  assert.equal(rejected.success, false);
  assert.doesNotMatch(JSON.stringify(rejected), /fixture-secret/);
  assert.equal(fs.readFileSync(path, 'utf8'), text + 'Edited');
});

test('G9 Codex skills use the real declaration path and preserve TOML comments', async t => {
  const f = fixture(t);
  const tab = { tab: 'skills', engine: 'codex' };
  const path = f.file('P/.agents/skills/demo/SKILL.md', 'demo');
  const config = f.file('home/.codex/config.toml', '# keep\n');
  const { version, rows } = await f.send(tab);
  assert.equal(rows[0].skillPath, path);
  const change = { ...tab, action: 'toggle', id: rows[0].id, enabled: false, version };
  const disabled = await f.send(change);
  assert.equal(disabled.success, true);
  const content = fs.readFileSync(config, 'utf8');
  assert.ok(content.includes(path));
  assert.equal(disabled.rows[0].enabled, false);
  const enabled = await f.send({ ...change, enabled: true, version: disabled.version });
  assert.equal(enabled.rows[0].enabled, true);
  assert.equal(fs.readFileSync(config, 'utf8'), content.replace('false', 'true'));
  assert.equal(fs.readFileSync(path, 'utf8'), 'demo');
});

test('G9 Claude skill rename cannot overwrite an existing disabled file', async t => {
  const f = fixture(t);
  const tab = { tab: 'skills' };
  const path = f.file('P/.claude/skills/sample/SKILL.md', 'fixture');
  f.workspace.fs = {
    rename: async (src, dest, options) => {
      assert.equal(options.overwrite, false);
      fs.renameSync(src.fsPath, dest.fsPath);
    }
  };
  const initial = await f.send(tab);
  const disabled = await f.send({ ...tab, version: initial.version, id: initial.rows[0].id, action: 'toggle', enabled: false });
  assert.equal(disabled.rows[0].enabled, false);
  f.window.showWarningMessage = async (_title, _opts, yes) => { fs.writeFileSync(path, 'other'); return yes; };
  const rejected = await f.send({ ...tab, version: disabled.version, id: disabled.rows[0].id, action: 'toggle', enabled: true });
  assert.equal(rejected.success, false);
  assert.equal(fs.readFileSync(path, 'utf8'), 'other');
  assert.equal(fs.readFileSync(path + '.disabled', 'utf8'), 'fixture');
});

test('G9 no cross-engine writes or remote lookup during marketplace preview', async t => {
  const f = fixture(t);
  const path = f.file('P/.codemoss/prompt.json', '{"prompts":{"p":{"provider":"codex","name":"C","content":"body"}}}');
  const before = fs.readFileSync(path, 'utf8');
  const state = await f.send({});
  assert.deepEqual(state.rows, []);
  assert.equal((await f.send({ action: 'delete', id: 'p', version: state.version })).success, false);
  assert.equal((await f.send({ action: 'delete', engine: 'codex', id: 'p', version: state.version })).success, false);
  assert.equal(fs.readFileSync(path, 'utf8'), before);
  const mcp = await f.send({ tab: 'mcp', action: 'market' });
  assert.ok(mcp.market.length >= 3);
  assert.equal(fs.existsSync(join(f.home, '.claude', '.claude.json')), false);
});

test('G9 isolated preview advertises no external marketplace', async t => {
  const f = fixture(t);
  const old = process.env.CCGUI_OFFLINE_PREVIEW;
  process.env.CCGUI_OFFLINE_PREVIEW = '1';
  t.after(() => {
    if (old === undefined) delete process.env.CCGUI_OFFLINE_PREVIEW;
    else process.env.CCGUI_OFFLINE_PREVIEW = old;
  });
  const list = await f.send({ tab: 'mcp' });
  assert.equal(list.online, false);
});

test('G9 adding the 501st directory cannot make the skills page unreadable',async t=>{
  const f=fixture(t);
  for(let i=0;i<500;i++) f.file('P/.claude/skills/dir'+i+'/file.txt','keep');
  const request={tab:'skills'};
  const original=await f.send(request);
  const reply=await f.send({...request,version:original.version,action:'add',name:'overflow',body:'safe'});
  assert.equal(reply.error,'large');
  assert.equal(fs.existsSync(join(f.project,'.claude/skills/overflow')),false);
  assert.equal((await f.send(request)).success,true);
});

test('G9 the combined skill byte budget is checked before replacing a declaration',async t=>{
  const f=fixture(t);
  for(let i=0;i<31;i++) f.file('P/.claude/skills/d'+i+'/SKILL.md','a'.repeat(100000));
  const file=f.file('P/.claude/skills/small/SKILL.md','keep');
  const request={tab:'skills'};
  const original=await f.send(request);
  const {id,name}=original.rows.find(row=>row.name==='small');
  const reply=await f.send({...request,id,name,version:original.version,action:'edit',body:'界'.repeat(20000)});
  assert.equal(reply.error,'large');
  assert.equal(fs.readFileSync(file,'utf8'),'keep');
});

test('the combined skills list binds each grant to its scope and rechecks the target during confirmation', async t => {
  const f = fixture(t);
  const global = f.file('home/.claude/skills/demo/SKILL.md', 'global');
  const project = f.file('P/.claude/skills/demo/SKILL.md', 'project');
  const tab = { tab: 'skills', scope: 'global', includeProject: true };
  const latest = await f.send(tab);
  assert.equal(latest.rows[0].body, 'global');
  assert.equal(latest.project.rows[0].body, 'project');
  const edit = { ...tab, scope: 'project', action: 'edit', name: 'demo',
    id: latest.project.rows[0].id, body: 'new', version: latest.project.version };
  assert.equal((await f.send({ ...edit, version: latest.version })).error, 'conflict');
  const changed = await f.send(edit);
  assert.equal(changed.project.rows[0].body, 'new');
  assert.equal(changed.rows[0].body, 'global');
  assert.equal((await f.send(edit)).error, 'conflict');
  f.window.showWarningMessage = async (_title, _opts, accept) => {
    fs.writeFileSync(project, 'external');
    return accept;
  };
  assert.equal((await f.send({ ...edit, version: changed.project.version })).error, 'conflict');
  assert.equal(fs.readFileSync(project, 'utf8'), 'external');
  assert.equal(fs.readFileSync(global, 'utf8'), 'global');
});

test('the combined MCP list preserves same-name scopes and never authorizes a Codex project', async t => {
  const f = fixture(t);
  const path = f.file('home/.claude/.claude.json', JSON.stringify({
    mcpServers: { demo: { command: 'global-private' } },
    projects: { [f.project]: { mcpServers: { demo: { command: 'local-private' } } } },
  }));
  const tab = { tab: 'mcp', scope: 'global', includeProject: true };
  const state = await f.send(tab);
  assert.equal(state.project.rows.length, 1);
  assert.doesNotMatch(JSON.stringify(state), /-private/);
  const change = { ...tab, action: 'toggle', id: 'demo', enabled: false, version: state.project.version };
  assert.equal((await f.send(change)).error, 'conflict');
  const result = await f.send({ ...change, scope: 'project' });
  assert.equal(result.rows[0].enabled, true);
  assert.equal(result.project.rows[0].enabled, false);
  assert.equal(JSON.parse(fs.readFileSync(path, 'utf8')).disabledMcpServers, undefined);
  assert.equal((await f.send({ ...tab, engine: 'codex' })).success, false);
});

test('an unsafe project cannot hide global skills or borrow their grants', async t => {
  const f = fixture(t);
  const global = f.file('home/.claude/skills/demo/SKILL.md', 'keep');
  fs.symlinkSync(join(f.home, '.claude'), join(f.project, '.claude'), 'junction');
  const tab = { tab: 'skills', scope: 'global', includeProject: true };
  const state = await f.send(tab);
  assert.equal(state.rows[0].name, 'demo');
  assert.equal(state.project.error, 'unsafe');
  assert.equal(state.project.version, undefined);
  const write = await f.send({ ...tab, scope: 'project', action: 'toggle',
    id: state.rows[0].id, enabled: false, version: state.version });
  assert.equal(write.success, false);
  assert.equal(fs.readFileSync(global, 'utf8'), 'keep');
});
