import * as fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { isAbsolute } from 'path';
import * as vscode from 'vscode';
import { isLikelyNodeExecutable } from '../../nodeDetectorUtils';
import { isNodeVersionSupported } from '../../nodeRequirements';
import { inWorkspace } from './ClaudeRuntime';
import { basicFont } from './basicFont';
import type { SettingsStore } from './SettingsStore';

export type PathKey = 'nodePath' | 'claudeCliPath' | 'claudeConfigDir' | 'uiFont' | 'codeFont';
const isFont = (key: PathKey) => key === 'uiFont' || key === 'codeFont';

export function globalPath(key: 'nodePath' | 'claudeConfigDir') {
  const value = vscode.workspace.getConfiguration('ccGui').inspect<unknown>(key)?.globalValue;
  return typeof value === 'string' ? value : '';
}

function target(key: PathKey, path: string, workspace: string) {
  if (!path) return { file: '', revision: '' };
  if (!isAbsolute(path) || path.length > 4096 || /[\x00-\x1f]/.test(path)) throw new Error('invalid_path');
  const file = fs.realpathSync(path);
  const roots = [workspace, ...(vscode.workspace.workspaceFolders ?? []).map(folder => folder.uri.fsPath)];
  if (roots.some(root => inWorkspace(fs.realpathSync(root), file))) throw new Error('project_target');
  const stat = fs.statSync(file, { bigint: true });
  if (key === 'claudeConfigDir' ? !stat.isDirectory() : !stat.isFile()) throw new Error('wrong_type');
  if (key === 'nodePath' && !isLikelyNodeExecutable(file)) throw new Error('invalid_node');
  if (key === 'nodePath' || key === 'claudeCliPath') fs.accessSync(file, fs.constants.X_OK);
  return { file, revision: JSON.stringify([file, stat.dev, stat.ino, stat.size, stat.ctimeNs].map(String)) };
}

// Only probe executables after native confirmation. Do not inherit provider keys or NODE_OPTIONS.
async function nodeVersion(path: string) {
  const { SystemRoot, PATH, HOME, USERPROFILE } = process.env;
  const { stdout } = await promisify(execFile)(path,['--version'], {
    env: { SystemRoot, PATH, HOME, USERPROFILE }, timeout: 3500, maxBuffer: 256,
  });
  const version = stdout.trim();
  if (!/^v\d+\.\d+\.\d+$/.test(version) || !isNodeVersionSupported(version)) throw new Error('invalid_node');
  return version;
}

export async function saveBasicPath(key: PathKey, value: unknown, store: SettingsStore, workspace: string,
  current: () => boolean, signal: AbortSignal) {
  const zh = vscode.env.language.startsWith('zh');
  const cancelled = new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once:true }));
  if (isFont(key) && value === null) {
    const selected = await Promise.race([vscode.window.showOpenDialog({
      canSelectMany:false, canSelectFolders:false, filters:{Fonts:['ttf','otf']},
    }), cancelled]);
    if (!selected || selected[0]?.scheme !== 'file' || !current()) return false;
    value = selected[0].fsPath;
  }
  if (typeof value !== 'string') return false;
  const path = value.trim();
  const before = target(key,path,workspace);
  const actual = before.file;
  const title = zh ? '确认更新 CC GUI 用户设置？' : 'Update CC GUI user settings?';
  const label = zh ? '保存' : 'Save';
  const note = zh ? '仅使用可信的程序、字体与配置目录。环境更改后请重新加载窗口并新建对话。'
    : 'Only use trusted executables, fonts and profiles. Reload the window and start a new chat after environment changes.';
  const probe = key === 'nodePath' && actual ? (zh ? '保存前将执行该程序的 --version 命令。' : 'Will run this executable with --version before saving.') : '';
  const detail = [key, actual || (zh ? '恢复默认值' : 'Restore default'), probe, note].filter(Boolean).join('\n');
  const choice = await Promise.race([vscode.window.showWarningMessage(title, {modal:true,detail}, label), cancelled]);
  if (choice !== label || !current() || target(key,path,workspace).revision !== before.revision) return false;
  const version = key === 'nodePath' && actual ? await nodeVersion(actual) : undefined;
  if (isFont(key) && actual) basicFont(actual, false);
  if (!current() || target(key,path,workspace).revision !== before.revision) return false;
  if (isFont(key)) {
    const payload = JSON.stringify(actual ? {mode:'customFile',customFontPath:actual} : {mode:'followEditor'});
    if (key === 'uiFont') await store.setUiFontConfig(payload);
    else await store.setCodeFontConfig(payload);
  } else if (key === 'claudeCliPath') await store.setClaudeCliPath(JSON.stringify({path:actual}));
  else await vscode.workspace.getConfiguration('ccGui').update(key,actual || undefined,vscode.ConfigurationTarget.Global);
  return version ?? true;
}
