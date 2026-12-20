// Feed published GitHub Releases and a full local tag mirror into a read-only comparison.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ancestor, gitValue, prepare, sha } from './sync-candidate.mjs';
import source from './candidate/source.json' with { type:'json' };
import patches from './candidate/patches.json' with { type:'json' };

function tag(name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,199}$/.test(name)) throw new Error('Unexpected tag');
  return name;
}

function readTags(repo) {
  const names = gitValue(repo,'tag','--list').split('\n').filter(Boolean);
  return new Map(names.map(name => [tag(name),sha(gitValue(repo,'rev-parse','--verify','refs/tags/'+name+'^{commit}'))]));
}

export function reconcile(tags, releases, previous, base, compare) {
  if (!Array.isArray(releases) || !previous || typeof previous !== 'object' || Array.isArray(previous)) {
    throw new Error('Invalid Release or tag inventory');
  }
  const moved = Object.entries(previous).filter(([name, id]) => tags.get(tag(name)) !== sha(id)).map(([name]) => name);
  const published = new Set();
  for (const release of releases) {
    if (typeof release?.draft !== 'boolean' || typeof release.prerelease !== 'boolean') throw new Error('Invalid Release flags');
    if (!release.draft && !release.prerelease) published.add(tag(release.tag_name));
  }
  const missing = [...published].filter(name => !tags.has(name));
  const tagOnly = [...tags.keys()].filter(name => !published.has(name));
  const pending = new Map();
  const diverged = [];
  for (const name of published) {
    const id = tags.get(name);
    if (!id || id === base || compare(id,base)) continue;
    if (!compare(base,id)) diverged.push(name);
    else pending.set(id,[...(pending.get(id) ?? []),name]);
  }
  const queue = [...pending].map(([id,names]) => ({ sha:id, tags:names }));
  // Releases may arrive newest first. Only a single ancestry chain can be replayed in order.
  queue.sort((a,b) => compare(a.sha,b.sha) ? -1 : compare(b.sha,a.sha) ? 1 : 0);
  for (let i = 1; i < queue.length; i++) {
    if (!compare(queue[i-1].sha,queue[i].sha)) {
      diverged.push(...queue[i-1].tags,...queue[i].tags);
      break;
    }
  }
  return { moved, missing, tagOnly, diverged, queue, blocked:!!(moved.length || missing.length || diverged.length) };
}

export function watch(repo, releases, out, previous, target, generate) {
  // patches.raw describes the imported trees. Acceptance can legitimately lag an import.
  const base = sha(source.candidate.sha);
  if (source.lastVerified !== null && !ancestor(repo,source.lastVerified,base)) {
    throw new Error('The imported candidate does not descend from the last verified release');
  }
  const tags = readTags(repo);
  if (!previous || typeof previous !== 'object' || Array.isArray(previous)) throw new Error('Invalid previous tags');
  // An explicitly imported PR has no release tag. Keep checking the last
  // real tag, while replaying patches from the imported commit.
  const pin = source.candidate.tag === null ? source.candidate.baseRelease : source.candidate;
  if (!ancestor(repo,sha(pin.sha),base)) throw new Error('Unexpected release ancestry');
  const ledger = { ...previous, [tag(pin.tag)]:pin.sha };
  const inventory = reconcile(tags,releases,ledger,base,(a,b) => ancestor(repo,a,b));
  if (Object.hasOwn(previous,pin.tag) && previous[pin.tag] !== pin.sha) {
    if (!inventory.moved.includes(pin.tag)) inventory.moved.push(pin.tag);
    inventory.blocked = true;
  }
  mkdirSync(out,{ recursive:true });
  const save = (name, data) => {
    const text = JSON.stringify(data,null,2)+'\n';
    const path = join(out,name);
    if (existsSync(path) && readFileSync(path,'utf8') === text) return;
    writeFileSync(path, text, { flag:'wx' });
  };
  save('inventory.json',{ ...inventory, base, verified:source.lastVerified === base });
  if (inventory.blocked) throw new Error('Review changed, missing or diverged tags in inventory.json');
  const targets = target ? [sha(target)] : inventory.queue.map(item => item.sha);
  let blocked = false;
  for (const id of targets) {
    const result = prepare({repo,base,target:id,raw:patches.raw,out,generate});
    console.log(id, result.status, result.duplicate ? 'existing' : 'new');
    if (result.status === 'conflict') blocked = true;
  }
  if (blocked) throw new Error('Patch conflicts, see report.json. No conflicted patch was exported');
  save('tags.json', Object.fromEntries(tags));
  console.log('Published targets pending:', inventory.queue.length, 'Tags without stable releases:', inventory.tagOnly.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [repo,releases,out,previous,target,mode] = process.argv.slice(2);
  if (!out || (mode && mode !== '--prepare')) throw new Error('Expected repository, releases.json, output, [previous.json] [SHA] [--prepare]');
  const read = path => JSON.parse(readFileSync(path,'utf8'));
  watch(resolve(repo), read(releases), resolve(out), previous && existsSync(previous) ? read(previous) : {}, target, mode === '--prepare');
}
