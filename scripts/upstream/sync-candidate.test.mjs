import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { reconcile } from './watch.mjs';
import { prepare } from './sync-candidate.mjs';

test('tag-only, alias, draft, two pending releases, retag and fork stay distinct', () => {
  const [a,b,c,d] = ['1','2','3','4'].map(s => s.repeat(40));
  const tags = new Map([['v1',a],['2',b],['v2',b],['v3',c],['beta',d],['draft',d],['orphan',d]]);
  const releases = [...tags.keys()].slice(0,-1).map(tag_name =>
    ({ tag_name, draft:tag_name === 'draft', prerelease:tag_name === 'beta' }));
  const compare = (from,to) => from < to && to !== d;
  const result = reconcile(tags,releases,{v1:a},a,compare);
  assert.equal(result.blocked,false);
  assert.deepEqual(result.queue,[{sha:b,tags:['2','v2']},{sha:c,tags:['v3']}]);
  assert.deepEqual(result.tagOnly,['beta','draft','orphan']);
  const siblings = reconcile(tags,releases,{},a,(from,to) => from === a && to !== a);
  assert.equal(siblings.blocked,true);
  assert.deepEqual(new Set(siblings.diverged),new Set(['2','v2','v3']));
  tags.set('v3',d);
  tags.delete('v2');
  const changed = reconcile(tags,releases,{v3:c},a,compare);
  assert.equal(changed.blocked,true);
  assert.deepEqual(changed.moved,['v3']);
  assert.deepEqual(changed.diverged,['v3']);
  assert.deepEqual(changed.missing,['v2']);
  assert.throws(() => reconcile(tags,[{draft:'false'}],{},a,compare), /flags/);
});

const git = (cwd,...args) => execFileSync('git',['-C',cwd,...args],{encoding:'utf8'}).trim();
function commit(cwd, files) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd,path)),{recursive:true});
    writeFileSync(join(cwd,path),content+'\n');
  }
  git(cwd,'add','.');
  git(cwd,'-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
  return git(cwd,'rev-parse','HEAD');
}

test('a second release replays the imported candidate even when acceptance is one release behind', t => {
  const root = mkdtempSync(join(tmpdir(),'ccgui releases '));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const [repo,vs,out] = ['jb','vs','out'].map(dir => join(root,dir));
  for (const dir of [repo,vs]) git(root,'init','-q',dir);
  const java = 'src/main/java/com/github/claudecodegui/handler/Example.java';
  const verified = commit(repo,{ 'webview/widget':'old', 'ai-bridge/service':'old', [java]:'String[] TYPES = {"get"};' });
  const shared = { 'webview/widget':'new', 'ai-bridge/service':'common' };
  const base = commit(repo,shared);
  const next = commit(repo,{ 'ai-bridge/service':'changed' });
  const after = commit(repo,{ [java]:'String[] TYPES = {"get","set"};' });
  const tags = { v1:verified,v2:base,v3:next,v4:after };
  for (const [tag,id] of Object.entries(tags)) git(repo,'tag','--no-sign',tag,id);
  const raw = commit(vs,{ ...shared,'src/bridge/handlers/TestHandler.ts':"supportedEvents = ['get'];" });
  commit(vs,{ 'webview/widget':'adapted' });
  mkdirSync(join(vs,'candidate'));
  for (const file of ['watch.mjs','sync-candidate.mjs','audit.mjs']) {
    copyFileSync(new URL(file,import.meta.url),join(vs,file));
  }
  const source = { candidate:{tag:'v2',sha:base},lastVerified:verified,lastPublished:null };
  const write = (file,data) => writeFileSync(join(vs,file),JSON.stringify(data));
  write('candidate/source.json',source);
  write('candidate/patches.json',{raw});
  write('releases.json',Object.keys(tags).reverse().map(tag_name => ({tag_name,draft:false,prerelease:false})));
  const run = (dir,previous = '') => execFileSync(process.execPath,['watch.mjs',repo,'releases.json',dir,previous,'','--prepare'],
    {cwd:vs,stdio:'pipe'});
  run(out);
  const inventory = JSON.parse(readFileSync(join(out,'inventory.json')));
  assert.equal(inventory.base,base);
  assert.equal(inventory.verified,false);
  assert.deepEqual(inventory.queue.map(item => item.sha),[next,after]);
  write('previous.json',{v2:verified});
  const blocked = join(root,'blocked');
  assert.throws(() => run(blocked,'previous.json'),/changed, missing or diverged/);
  assert.deepEqual(readdirSync(blocked),['inventory.json']);
  assert.deepEqual(JSON.parse(readFileSync(join(blocked,'inventory.json'))).moved,['v2']);
  assert.equal(readFileSync(join(vs,'webview/widget'),'utf8'),'adapted\n');
  assert.deepEqual(JSON.parse(readFileSync(join(vs,'candidate/source.json'))),source);
  write('candidate/source.json',{...source,candidate:{tag:null,sha:base,baseRelease:{tag:'v1',sha:verified}}});
  const pr = join(root,'pull-request');
  run(pr);
  assert.deepEqual(JSON.parse(readFileSync(join(pr,'inventory.json'))).queue,inventory.queue);
  write('previous.json',{v1:base});
  assert.throws(() => run(join(root,'retag'),'previous.json'),/changed, missing or diverged/);
});

test('a clean index handles host-only changes, idempotent patch export and conflicts without writing to either repo', t => {
  const root = mkdtempSync(join(tmpdir(),'ccgui sync '));
  const prev = process.cwd();
  t.after(() => { process.chdir(prev); rmSync(root,{recursive:true,force:true}); });
  const [repo, vs, out] = ['jb','vs','out'].map(dir => join(root,dir));
  for (const dir of [repo,vs]) git(root,'init','-q',dir);
  const shared = { 'webview/widget':'original', 'ai-bridge/service':'common' };
  const java = 'src/main/java/com/github/claudecodegui/handler/Example.java';
  const base = commit(repo,{ ...shared,[java]:'String[] TYPES = {"get"};' });
  const raw = commit(vs,{ ...shared, 'src/bridge/handlers/TestHandler.ts':"supportedEvents = ['get'];" });
  commit(vs,{ 'webview/widget':'adapted' });
  const host = commit(repo,{ [java]:'String[] TYPES = {"get"}; // changed behavior' });
  const next = commit(repo,{ 'ai-bridge/new file':'extra' });
  const conflict = commit(repo,{ 'webview/widget':'changed upstream' });
  process.chdir(vs);
  writeFileSync(join(vs,'webview/widget'),'uncommitted');
  const run = target => prepare({repo,base,target,raw,out,generate:true});
  const inherited = join(root,'inherited-index');
  const previousIndex = process.env.GIT_INDEX_FILE;
  process.env.GIT_INDEX_FILE = inherited;
  let result;
  try {
    result = run(host);
  } finally {
    if (previousIndex === undefined) delete process.env.GIT_INDEX_FILE;
    else process.env.GIT_INDEX_FILE = previousIndex;
  }
  assert.equal(readdirSync(root).includes('inherited-index'),false);
  const report = JSON.parse(readFileSync(join(result.output,'report.json')));
  assert.equal(report.reviewHost,true);
  assert.deepEqual(report.events.introduced,[]);
  assert.equal(result.status,'unchanged');
  const clean = run(next);
  assert.equal(clean.status,'review');
  git(vs,'apply','--check',join(clean.output,'candidate.patch'));
  assert.equal(run(next).duplicate,true);
  assert.equal(readdirSync(out).length,2);
  writeFileSync(join(clean.output,'candidate.patch'),'external change');
  assert.throws(() => run(next),/changed/);
  assert.equal(readFileSync(join(clean.output,'candidate.patch'),'utf8'),'external change');
  const blocked = run(conflict);
  assert.deepEqual(blocked.conflicts,['webview/widget']);
  assert.deepEqual(readdirSync(blocked.output),['report.json']);
  assert.throws(() => prepare({repo,base:next,target:host,raw,out}),/diverged/);
  assert.throws(() => run('--help'),/full commit/);
  assert.equal(git(repo,'status','--porcelain'),'');
  assert.equal(git(vs,'status','--porcelain'),'M webview/widget');
  assert.equal(readFileSync(join(vs,'webview/widget'),'utf8'),'uncommitted');
});
