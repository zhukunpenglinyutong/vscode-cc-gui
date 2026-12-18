import { createHash } from 'crypto';
import { lstatSync, realpathSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { applyEdits, modify } from 'jsonc-parser/lib/esm/main';
import type { Memento } from 'vscode';
import { isRecord } from './fileUndoPlan';
import { claudeConfigDirectory } from './claudeConfigDirectory';
import { readSnapshot, commitConfig } from './configTransaction';
import { parseObject } from './hooks/declarations';
import type { SettingsStore } from './SettingsStore';

export type Feature = 'commit' | 'promptEnhancer';
export type Section = Feature | 'permissions';
export type Snapshot = { stamp: string; values: object; file?: string };

function stamp(parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function object(value: unknown) {
  if (value === undefined) return {};
  if (!isRecord(value)) throw new Error('invalid');
  return value;
}

function prompt(value: unknown) {
  if (typeof value !== 'string' || value.length > 32768 || value.includes('\0')) throw new Error('invalid');
  return value;
}

function model(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][\w.:/+@-]{0,159}$/.test(value)) throw new Error('invalid');
  return value;
}

function aiConfig(state: Memento, tab: Feature) {
  const raw = object(state.get(tab === 'commit' ? 'ccg.commit_ai_config' : 'ccg.prompt_enhancer_config'));
  const models = object(raw.models);
  for (const engine of ['claude', 'codex']) {
    if (models[engine] !== undefined) model(models[engine]);
  }
  return raw;
}

export function featureSettings(state: Memento, store: SettingsStore, workspace: string, tab: Feature): Snapshot {
  const raw = aiConfig(state, tab);
  const config: unknown = tab === 'commit' ? store.getCommitAiConfig() : store.getPromptEnhancerConfig();
  if (!isRecord(config)) throw new Error('invalid');
  if (tab === 'promptEnhancer') return { stamp: stamp([tab,raw]), values: config };
  const projects = object(state.get('ccg.project_commit_prompt'));
  const globalPrompt = prompt(store.getCommitPrompt());
  const projectPrompt = prompt(projects[workspace] === undefined ? '' : projects[workspace]);
  return { stamp: stamp([tab,raw,globalPrompt,workspace,projects]), values: { ...config, globalPrompt, projectPrompt } };
}

export function saveFeature(state: Memento, store: SettingsStore, workspace: string,
  tab: Feature, key: string, value: unknown) {
  if (tab === 'commit' && key === 'global') return store.setCommitPrompt(JSON.stringify({prompt:prompt(value)}));
  if (tab === 'commit' && key === 'project') {
    return store.setProjectCommitPrompt(JSON.stringify({prompt:prompt(value)}),workspace);
  }
  const config = { ...aiConfig(state, tab) };
  if (key === 'provider' && (value === null || value === 'claude' || value === 'codex')) {
    config.provider = value;
  } else if (key === 'model' && (config.provider === 'claude' || config.provider === 'codex')) {
    config.models = { ...object(config.models), [config.provider]: model(value) };
  } else throw new Error('invalid');
  return tab === 'commit' ? store.setCommitAiConfig(JSON.stringify(config)) : store.setPromptEnhancerConfig(JSON.stringify(config));
}

function rules(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 256 || !value.every(rule =>
    typeof rule === 'string' && rule.length > 0 && rule.length <= 1024 && !/[\x00-\x1f\x7f]/.test(rule))) {
    throw new Error('invalid');
  }
  return value;
}

const maxSettingsBytes = 2 * 1024 * 1024;

export function permissionSettings() {
  const dir = claudeConfigDirectory();
  const current = lstatSync(dir,{throwIfNoEntry:false});
  if (current ? !current.isDirectory() || realpathSync(dir) !== dir
    : dir !== join(realpathSync(homedir()),'.claude')) throw new Error('unsafe');
  const file = join(dir,'settings.json');
  const stat = lstatSync(file,{throwIfNoEntry:false});
  if (stat && (!stat.isFile() || stat.size > maxSettingsBytes)) throw new Error('unsafe');
  const before = readSnapshot(file);
  const content = before.content ?? '{}';
  const entry = object(parseObject(content).value.permissions);
  const values = Object.fromEntries(['allow','ask','deny'].map(key =>
    [key, rules(entry[key] === undefined ? [] : entry[key])]));
  return { file, before, content, stamp: stamp([file,before.version,content]), values };
}

// The Webview supplies just one list. Edit that path, retaining opaque sibling settings.
export function prepareRules(snapshot: ReturnType<typeof permissionSettings>, key: string, data: unknown) {
  if (!['allow','ask','deny'].includes(key)) throw new Error('invalid');
  const list = rules(data);
  if (new Set(list).size !== list.length || list.some(item => !/^[A-Za-z][\w.-]*(?:\(.+\))?$/.test(item))) {
    throw new Error('invalid');
  }
  const edits = modify(snapshot.content, ['permissions',key], list, {
    formattingOptions: { insertSpaces:true,tabSize:2,eol:snapshot.content.includes('\r\n') ? '\r\n' : '\n' },
  });
  const content = applyEdits(snapshot.content,edits);
  if (Buffer.byteLength(content) > maxSettingsBytes) throw new Error('invalid');
  parseObject(content);
  const previous = snapshot.values[key];
  const removed = previous.filter(rule => !list.includes(rule));
  const added = list.filter(rule => !previous.includes(rule));
  const changes = [...removed.map(rule => '− ' + rule), ...added.map(rule => '+ ' + rule)].join('\n');
  if (!changes || changes.length > 4096 || /[\u202a-\u202e\u2066-\u2069]/u.test(changes)) throw new Error('invalid');
  return { changes, commit: () => commitConfig([{before:snapshot.before,content}]) };
}
