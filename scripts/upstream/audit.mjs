// Run from vscode-cc-gui. Only committed objects are read, never the worktrees.
import { execFileSync } from 'node:child_process';

const [upstream, from, to, localRef = 'HEAD'] = process.argv.slice(2);
if (!to || process.argv.length > 6) {
  throw new Error('Usage: node scripts/upstream/audit.mjs <jetbrains-dir> <base> <target> [vscode-ref]');
}

function git(repo, args, input) {
  return execFileSync('git', ['-C', repo, ...args], { input, maxBuffer: 32 * 1024 * 1024 });
}

function commit(repo, ref) {
  return git(repo, ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}']).toString().trim();
}

const refs = { base: commit(upstream, from), target: commit(upstream, to), local: commit('.', localRef) };
git(upstream, ['merge-base', '--is-ancestor', refs.base, refs.target]);

function tree(repo, sha) {
  const files = new Map();
  for (const line of git(repo, ['ls-tree', '-rz', sha]).toString().split('\0')) {
    if (!line) continue;
    const separator = line.indexOf('\t');
    files.set(line.slice(separator + 1), line.slice(0, separator));
  }
  return files;
}

const base = tree(upstream, refs.base);
const target = tree(upstream, refs.target);
const local = tree('.', refs.local);
const paths = {};
for (const dir of ['webview', 'ai-bridge']) {
  // Compare current endpoints. Ignore paths already gone on both sides.
  const groups = { same: [], localOnly: [], upstreamOnly: [], diverged: [] };
  for (const path of [...new Set([...local.keys(), ...target.keys()])].sort()) {
    if (!path.startsWith(dir + '/')) continue;
    const [v, b, j] = [local.get(path), base.get(path), target.get(path)];
    if (v === j) groups.same.push(path);
    else if (b === j) groups.localOnly.push(path);
    else if (b === v) groups.upstreamOnly.push(path);
    else groups.diverged.push(path);
  }
  if (![local, target].every(files => [...files.keys()].some(p => p.startsWith(dir + '/')))) {
    throw new Error('Expected both projects to include ' + dir);
  }
  paths[dir] = groups;
}

// SettingsHandler shares this table with the Webview. Recognize only its
// audited construction and read the blob from the requested VS commit.
function chatEvents(repo, files, handler) {
  const path = 'src/bridge/chatPreferences.ts';
  const id = files.get(path)?.split(' ')[2];
  const fail = () => { throw new Error('Review new event syntax in ' + path); };
  if (!id || !/import\s*{\s*chatPreferenceEvents\s*}\s*from\s*['"]\.\.\/chatPreferences['"]/.test(handler)) fail();
  const code = git(repo, ['cat-file', 'blob', id]).toString('utf8');
  const fields = code.match(/export const notificationFields\s*=\s*\{([^{}]+)\}\s*as const;/)?.[1];
  const body = code.match(/export const chatPreferenceEvents\s*=\s*\[([^;]+)\];/)?.[1];
  if (!fields || !body) fail();
  const items = text => text.split(',').map(s => s.trim()).filter(Boolean);
  const spread = /\.\.\.Object\.keys\(notificationFields\)\.flatMap\(key\s*=>\s*\[([^\]]+)\]\s*\)\s*,?\s*$/;
  const match = body.match(spread);
  if (!match) fail();
  const names = items(body.slice(0,match.index)).map(s => s.match(/^['"](\w+)['"]$/)?.[1] ?? fail());
  const prefixes = items(match[1]).map(s => s.match(/^['"]((?:set|get)_)['"]\s*\+\s*key$/)?.[1] ?? fail());
  if (new Set(prefixes).size !== 2) fail();
  for (const field of items(fields)) {
    const key = field.match(/^(\w+)\s*:\s*['"]\w+['"]$/)?.[1] ?? fail();
    for (const prefix of prefixes) names.push(prefix + key);
  }
  return names;
}

// Approximation limited to known handler declaration forms.
// Batch by object ID to avoid interpreting filenames as revisions or executing repo code.
function declarations(repo, files, java) {
  const prefix = java ? 'src/main/java/com/github/claudecodegui/handler/' : 'src/bridge/handlers/';
  const selected = [...files].filter(([p]) =>
    p.startsWith(prefix) && p.endsWith(java ? '.java' : 'Handler.ts'));
  if (!selected.length) throw new Error('Handler directory missing: ' + prefix);
  const ids = selected.map(([, entry]) => entry.split(' ')[2]);
  const blobs = git(repo, ['cat-file', '--batch'], ids.join('\n') + '\n');
  let cursor = 0;
  const events = new Map();
  for (const [path] of selected) {
    const end = blobs.indexOf(10, cursor);
    const size = Number(blobs.toString('ascii', cursor, end).split(' ')[2]);
    if (!Number.isInteger(size)) throw new Error('Cannot read ' + path);
    const code = blobs.toString('utf8', end + 1, end + 1 + size)
      .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '');
    cursor = end + 2 + size;
    const constants = new Map([...code.matchAll(/\b(\w+)\s*=\s*['"](\w+)['"]/g)]
      .map(([, key, value]) => [key, value]));
    const pattern = java
      ? /(?:\b(?:SUPPORTED_)?TYPES\s*=\s*\{|getSupportedTypes\(\)\s*\{\s*return\s+new String\[\]\s*\{)([^}]*)\}/g
      : /\bsupportedEvents\s*=\s*\[([^\]]*)\]/g;
    const names = new Set();
    for (const [, body] of code.matchAll(pattern)) {
      for (const field of body.split(',').map(s => s.trim()).filter(Boolean)) {
        if (!java && path === prefix + 'SettingsHandler.ts' && field === '...chatPreferenceEvents') {
          for (const name of chatEvents(repo, files, code)) names.add(name);
          continue;
        }
        const name = constants.get(field) ?? field.match(/^['"]([\w.-]+)['"]$/)?.[1];
        if (!name) throw new Error('Review new event syntax in ' + path + ' / ' + field);
        names.add(name);
      }
    }
    if (path.endsWith('/CodexNativeDataHandler.java')) {
      for (const [, name] of code.matchAll(/"(codex_native_\w+)"\s*,\s*"codex\./g)) {
        names.add(name);
      }
    }
    const hasDeclaration = java ? /\bgetSupportedTypes\(\)\s*\{/.test(code) : /\bsupportedEvents\s*=/.test(code);
    // DiffHandler combines the individual handler declarations in handler/diff/.
    if (!names.size && hasDeclaration && !path.endsWith('/DiffHandler.java')) {
      throw new Error('Review new event syntax in ' + path);
    }
    for (const name of names) events.set(name, path.slice(prefix.length));
  }
  if (!events.size) throw new Error('No handler declarations detected in ' + prefix);
  return events;
}

const prev = declarations(upstream, base, true);
const jb = declarations(upstream, target, true);
const vs = declarations('.', local, false);
const minus = (a, b) => [...a.keys()].filter(k => !b.has(k)).sort();
const only = (a, b) => Object.fromEntries(minus(a, b).map(k => [k, a.get(k)]));
const events = {
  shared: [...jb.keys()].filter(k => vs.has(k)).sort(),
  jetbrainsOnly: only(jb, vs),
  vscodeOnly: only(vs, jb),
  introduced: minus(jb, prev),
  retired: minus(prev, jb),
};
const changedJava = git(upstream, ['diff', '--no-renames', '--name-only', '-z',
  refs.base, refs.target, '--', 'src/main/java']).toString().split('\0').filter(Boolean);
console.log(JSON.stringify({ refs, paths, events, changedJava }, null, 2));
