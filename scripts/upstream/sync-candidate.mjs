// All writes (including Git objects and the index) stay outside both source repositories.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { devNull, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const folders = ['webview', 'ai-bridge'];
const binary = ['diff','--no-ext-diff','--no-textconv','--no-renames','--binary','--full-index'];
// A hook can pass GIT_INDEX_FILE or GIT_DIR into the process. Even git -C
// would then write to the caller's index instead of the temporary one.
const env = { GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:devNull, LC_ALL:'C' };
for (const key of ['PATH','SystemRoot','TMPDIR','TEMP','TMP']) {
  if (process.env[key]) env[key] = process.env[key];
}
const options = { env, maxBuffer:128*1024*1024, stdio:['pipe','pipe','pipe'] };
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], options);
export const gitValue = (repo, ...args) => git(repo, ...args).toString().trim();

export function sha(input) {
  if (typeof input !== 'string' || !/^[0-9a-f]{40}$/.test(input)) throw new Error('Expected a full commit SHA');
  return input;
}

export function ancestor(repo, base, target) {
  const result = spawnSync('git', ['-C',repo,'merge-base','--is-ancestor',sha(base),sha(target)], options);
  if (result.status === 0 || result.status === 1) return result.status === 0;
  throw new Error('Missing Git history, fetch both commits before retrying');
}

function checkPaths(repo, target) {
  const seen = new Set();
  for (const entry of git(repo,'ls-tree','-rz',target,'--',...folders).toString().split('\0').filter(Boolean)) {
    const path = entry.slice(entry.indexOf('\t') + 1);
    const normalized = path.normalize('NFC').toLowerCase();
    if (!/^100(644|755) blob /.test(entry) || seen.has(normalized) ||
      /[\\:\x00-\x1f\ufffd]|(^|\/)\.git(\/|$)/i.test(path)) throw new Error('Review unsafe or colliding upstream paths');
    seen.add(normalized);
  }
}

function replay(repo, target, local, raw, output) {
  const stage = mkdtempSync(join(tmpdir(),'ccgui-index-'));
  try {
    git(stage,'init','--bare','-q');
    const objects = [repo,'.'].map(dir => gitValue(dir,'rev-parse','--path-format=absolute','--git-path','objects'));
    if (objects.some(path => /[\r\n]/.test(path))) throw new Error('Invalid repository directory');
    writeFileSync(join(stage,'objects/info/alternates'), objects.join('\n')+'\n', { flag:'wx' });
    git(stage, 'read-tree', target);
    const patch = git('.', ...binary, raw, local, '--', ...folders);
    if (patch.length) {
      const args = ['-C', stage, 'apply','--cached','--whitespace=nowarn'];
      const result = spawnSync('git', [...args,'--check','-'], { ...options, input:patch });
      if (result.status !== 0) {
        const conflicts = [...new Set([...String(result.stderr).matchAll(/^error: (?:patch failed: )?((?:webview|ai-bridge)\/[^:\n]+):/gm)]
          .map(match => match[1]))];
        if (!conflicts.length) throw new Error('Cannot validate patch, inspect the source and Git history');
        return { status:'conflict', conflicts };
      }
      execFileSync('git', [...args,'-'], { ...options, input:patch });
    }
    const tree = gitValue(stage,'write-tree');
    checkPaths(stage, tree);
    const delta = git(stage,...binary,local,tree,'--',...folders);
    if (delta.length) writeFileSync(join(output,'candidate.patch'), delta, { flag:'wx' });
    return { status:delta.length ? 'review' : 'unchanged', patchHash:delta.length ? digest(delta) : null,
      trees:Object.fromEntries(folders.map(dir =>
      [dir,gitValue(stage,'rev-parse',tree+':'+dir)])) };
  } finally {
    rmSync(stage, { recursive:true, force:true });
  }
}

export function prepare({ repo, base, target, raw, out, generate = false }) {
  const local = sha(gitValue('.','rev-parse','HEAD'));
  if (!ancestor(repo,base,target)) throw new Error('Upstream has diverged, review ancestry');
  for (const dir of folders) {
    if (gitValue('.', 'rev-parse', sha(raw)+':'+dir) !== gitValue(repo,'rev-parse',base+':'+dir)) {
      throw new Error('Refresh the clean import before preparing a different base');
    }
  }
  checkPaths(repo,target);
  const output = resolve(out, [generate ? 'candidate':'report',base,target,local].join('-'));
  mkdirSync(resolve(out), { recursive:true });
  if (existsSync(output)) {
    if (!lstatSync(output).isDirectory() || !lstatSync(join(output,'report.json')).isFile()) {
      throw new Error('Expected a local report directory');
    }
    const saved = JSON.parse(readFileSync(join(output,'report.json'),'utf8'));
    if (!saved || saved.refs?.base !== base || saved.refs?.target !== target || saved.refs?.local !== local ||
      !['review','unchanged','report','conflict'].includes(saved.status)) throw new Error('Unexpected existing report');
    const patch = join(output,'candidate.patch');
    if (saved.status === 'review' ? !lstatSync(patch,{throwIfNoEntry:false})?.isFile()
      || digest(readFileSync(patch)) !== saved.patchHash : existsSync(patch)) {
      throw new Error('Existing candidate changed, review it before retrying in a new directory');
    }
    return { status:saved.status, duplicate:true, output };
  }
  const stage = mkdtempSync(resolve(out,'.planning-'));
  try {
    const script = fileURLToPath(new URL('audit.mjs',import.meta.url));
    const report = JSON.parse(execFileSync(process.execPath,[script,repo,base,target,local],options));
    report.changed = git(repo,'diff','--name-status','-M','-z',base,target).toString().split('\0').slice(0,-1);
    report.reviewHost = report.changedJava.length > 0;
    const result = generate ? replay(repo,target,local,raw,stage) : { status:'report' };
    writeFileSync(join(stage,'report.json'), JSON.stringify({ ...report, ...result },null,2)+'\n', { flag:'wx' });
    renameSync(stage,output);
    return { ...result, duplicate:false, output };
  } finally {
    rmSync(stage, { recursive:true, force:true });
  }
}
