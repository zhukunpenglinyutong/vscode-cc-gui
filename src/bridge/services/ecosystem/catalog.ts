import { createHash } from 'crypto';
import { lstatSync, realpathSync } from 'fs';
import { dirname, isAbsolute, relative, sep } from 'path';
import { applyEdits, modify } from 'jsonc-parser/lib/esm/main';
import { readSnapshot, type ConfigSnapshot } from '../configTransaction';

export class CatalogError extends Error { }
export function ensure(value: unknown, code = 'invalid'): asserts value {
  if (!value) throw new CatalogError(code);
}

export interface Source {
  tab: 'agents' | 'prompts' | 'mcp' | 'skills';
  engine: 'claude' | 'codex';
  project: boolean;
  workspace: string;
}

export interface Item {
  id: string;
  name: string;
  body?: string;
  enabled?: boolean;
  editable?: boolean;
  toggleable?: boolean;
  removable?: boolean;
}
export type Input = Record<string, unknown>;
export interface Mutation {
  target: string;
  destination?: string;
  global?: boolean;
  detail: string;
  commit: () => void | PromiseLike<void>;
}
export interface Catalog {
  rows: Item[];
  files: ConfigSnapshot[];
  change: (message: Input) => Mutation;
}

export function sourceOf(data: Input, workspace: string): Source {
  const { tab, scope, engine } = data;
  ensure(tab === 'agents' || tab === 'prompts' || tab === 'skills' || tab === 'mcp');
  ensure(scope === 'global' || scope === 'project');
  ensure(engine === 'claude' || engine === 'codex');
  ensure(scope === 'global' || (tab !== 'agents' && !(engine === 'codex' && tab === 'mcp')));
  return { tab, engine, project: scope === 'project', workspace };
}

export function revision(source: Source, catalog: Catalog) {
  const digest = createHash('sha256').update(JSON.stringify(source));
  for (const file of catalog.files) digest.update(JSON.stringify([file.path, file.version, file.content]));
  return digest.digest('hex');
}

export function within(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

// Never traverse a linked ancestor inside a configuration or workspace tree.
export function checkDirectory(path: string) {
  ensure(isAbsolute(path));
  let dir = path;
  while (!lstatSync(dir, { throwIfNoEntry: false })) {
    ensure(dirname(dir) !== dir);
    dir = dirname(dir);
  }
  ensure(lstatSync(dir).isDirectory() && realpathSync(dir) === dir, 'unsafe');
}

export function snapshot(path: string, limit = 4 * 1024 * 1024) {
  checkDirectory(dirname(path));
  const stat = lstatSync(path, { throwIfNoEntry: false });
  ensure(!stat || stat.size <= limit, 'large');
  return readSnapshot(path);
}

export function entryName(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value)
    && !(value in Object.prototype);
}

// Edit only the selected member. Serializing the whole document can round unrelated numeric IDs.
export function patch(content: string, path: string[], value: unknown) {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const edits = modify(content, path, value, { formattingOptions: { insertSpaces: true, tabSize: 2, eol } });
  return applyEdits(content, edits);
}
