import { createHash } from 'crypto';
import { lstatSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import { homedir } from 'os';
import * as vscode from 'vscode';
import { getStaticTOMLValue, parseTOML } from 'toml-eslint-parser';
import { checkedProviderToml, codexConfigDirectory } from '../CodexSettingsStore';
import { claudeConfigDirectory } from '../claudeConfigDirectory';
import { commitConfig, type ConfigSnapshot } from '../configTransaction';
import { checkDirectory, ensure, entryName, snapshot, type Source, type Catalog, type Input } from './catalog';

const maxDirectories = 500;
const maxBytes = 3 * 1024 * 1024;
const maxFile = 100000;

function roots(source: Source) {
  const claude = source.engine === 'claude';
  if (source.project) return [join(source.workspace, claude ? '.claude' : '.agents', 'skills')];
  if (claude) return [join(claudeConfigDirectory(), 'skills')];
  return [...new Set([join(homedir(), '.agents', 'skills'), join(codexConfigDirectory(), 'skills')])];
}

function codexStates(config: ConfigSnapshot) {
  const src = config.content ?? '';
  checkedProviderToml(src);
  const states = new Map<string, { enabled: boolean; range: number[] }>();
  for (const node of parseTOML(src, { tomlVersion: '1.0' }).body[0].body) {
    if (node.type !== 'TOMLTable' || getStaticTOMLValue(node.key).join('.') !== 'skills.config') continue;
    const [path, flag] = ['path', 'enabled'].map(key => node.body.find(field =>
      getStaticTOMLValue(field.key).join('.') === key)?.value);
    ensure(path && flag && node.kind === 'array');
    const key = getStaticTOMLValue(path);
    const enabled = getStaticTOMLValue(flag);
    ensure(typeof key === 'string' && typeof enabled === 'boolean' && !states.has(key));
    states.set(key, { enabled, range: flag.range });
  }
  return states;
}

/** Completion fallback and the settings editor must read the same TOML flags. */
export function disabledCodexSkillPaths() {
  const states = codexStates(snapshot(join(codexConfigDirectory(), 'config.toml')));
  const disabled = new Set<string>();
  for (const [file, state] of states) if (!state.enabled) disabled.add(resolve(file));
  return disabled;
}

function toggleCodex(config: ConfigSnapshot, path: string, enabled: boolean) {
  const src = config.content ?? '';
  const nl = src.includes('\r\n') ? '\r\n' : '\n';
  const range = codexStates(config).get(path)?.range;
  const content = range ? src.slice(0, range[0]) + enabled + src.slice(range[1])
    : src + ['', '[[skills.config]]', 'path = ' + JSON.stringify(path), 'enabled = ' + enabled, ''].join(nl);
  ensure(Buffer.byteLength(content) <= 4 * 1024 * 1024, 'large');
  ensure(codexStates({ ...config, content }).get(path)?.enabled === enabled);
  return {
    target: config.path, global: true, detail: path + ' · enabled = ' + enabled,
    commit: () => commitConfig([{ before: config, content }])
  };
}

function declarations(root: string, codex: boolean) {
  checkDirectory(root);
  if (!lstatSync(root, { throwIfNoEntry: false })) return [];
  const dirs = readdirSync(root, { withFileTypes: true });
  ensure(dirs.length <= maxDirectories, 'large');
  return dirs.flatMap(dir => {
    if (!dir.isDirectory() || dir.name.startsWith('.')) return [];
    const path = join(root, dir.name, 'SKILL.md');
    const on = lstatSync(path, { throwIfNoEntry: false });
    const off = !codex && lstatSync(path + '.disabled', { throwIfNoEntry: false });
    ensure(!(on && off), 'conflict');
    if (!on && !off) return [];
    const target = off ? path + '.disabled' : path;
    const id = createHash('sha256').update(target).digest('hex');
    return [{ id, name: dir.name, path, target, enabled: !off }];
  }).sort((a, b) => a.id.localeCompare(b.id));
}

function declarationEdit(data: Input, before: ConfigSnapshot, name: string, bytes: number) {
  ensure(typeof data.body === 'string' && data.body.trim() && !data.body.includes('\0')
    && Buffer.byteLength(data.body) <= maxFile, 'large');
  const content = data.body;
  ensure(bytes - Buffer.byteLength(before.content ?? '') + Buffer.byteLength(content) <= maxBytes, 'large');
  return { target: before.path, detail: name, commit: () => commitConfig([{ before, content }]) };
}

export function skills(source: Source): Catalog {
  const dirs = roots(source);
  const codex = source.engine === 'codex';
  const config = codex ? snapshot(join(codexConfigDirectory(), 'config.toml')) : undefined;
  const states = config && codexStates(config);
  const entries = dirs.flatMap(dir => declarations(dir, codex));
  let bytes = 0;
  const files = entries.map(entry => {
    const file = snapshot(entry.target, maxFile);
    ensure(file.content !== undefined, 'conflict');
    bytes += Buffer.byteLength(file.content);
    ensure(bytes <= maxBytes, 'large');
    return file;
  });
  const rows = entries.map(({ name, id, path, enabled }, i) =>
    ({ id, name, body: files[i].content, enabled: states?.get(path)?.enabled ?? enabled,
      ...(codex && { skillPath: path }) }));
  return {
    rows, files: config ? [...files, config] : files, change(data) {
      if (data.action === 'add') {
        ensure(entryName(data.name));
        if (lstatSync(dirs[0], { throwIfNoEntry: false })) {
          ensure(readdirSync(dirs[0]).length < maxDirectories, 'large');
        }
        const dest = join(dirs[0], data.name);
        ensure(!lstatSync(dest, { throwIfNoEntry: false }), 'conflict');
        return declarationEdit(data, snapshot(join(dest, 'SKILL.md')), data.name, bytes);
      }
      const i = rows.findIndex(row => row.id === data.id);
      ensure(i !== -1);
      const { name, target, path } = entries[i];
      if (data.action === 'delete') return {
        target, detail: name + ' · SKILL.md',
        commit: () => vscode.workspace.fs.delete(vscode.Uri.file(target), { useTrash: true, recursive: false })
      };
      if (data.action === 'edit') {
        ensure(data.name === name);
        return declarationEdit(data, files[i], name, bytes);
      }
      ensure(data.action === 'toggle' && typeof data.enabled === 'boolean' && rows[i].enabled !== data.enabled);
      if (config) return toggleCodex(config, path, data.enabled);
      const dest = data.enabled ? path : path + '.disabled';
      ensure(snapshot(dest).content === undefined, 'conflict');
      return {
        target, destination: dest, detail: dest, commit: () => vscode.workspace.fs.rename(
          vscode.Uri.file(target), vscode.Uri.file(dest), { overwrite: false })
      };
    }
  };
}
