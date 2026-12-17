import * as fs from 'fs';
import { homedir } from 'os';
import { isAbsolute, join, relative, resolve, sep } from 'path';
import type { CliToolId } from '../../cli/cliTools';
import { isRecord } from './codemossJsonStore';
import { cwdMatchesProject, isValidSessionId } from './historyEntrypoint';

export type Json = Record<string, unknown>;
export type CliEntry = {
  sessionId: string;
  cwd: string;
  title: string;
  messageCount?: number;
  firstTimestamp?: number;
  lastTimestamp?: number;
  model?: string;
  rows?: Json[];
};

export function cliHistoryRoot(provider: CliToolId) {
  const env = process.env;
  const home = homedir();
  switch (provider) {
    case 'grok': return join(env.GROK_HOME || join(home,'.grok'),'sessions');
    case 'pi': return env.PI_CODING_AGENT_SESSION_DIR || join(env.PI_CODING_AGENT_DIR || join(home,'.pi/agent'),'sessions');
    case 'omp': return env.OMP_CODING_AGENT_SESSION_DIR || join(env.OMP_CODING_AGENT_DIR || join(home,'.omp/agent'),'sessions');
    case 'kimi': {
      const modern = join(home,'.kimi-code');
      const legacy = join(home,'.kimi');
      const root = env.KIMI_CODE_HOME || env.KIMI_HOME || (!fs.existsSync(modern) && fs.existsSync(legacy) ? legacy : modern);
      return join(root,'sessions');
    }
    case 'opencode': return join(env.XDG_DATA_HOME || join(home,'.local/share'),'opencode');
    case 'minimax': return env.MINIMAX_CODE_HOME || env.MINIMAX_HOME || env.MINIMAX_DATA_DIR || join(home,'.minimax');
    case 'gemini': return join(home,'.gemini/antigravity-cli');
    case 'dsh': return env.DSH_HOME || join(home,'.dsh');
    case 'zcode': return env.ZCODE_HOME || join(home,'.zcode');
  }
}

export function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length <= 256 && isValidSessionId(id)
    && !id.startsWith('-') && !Object.prototype.hasOwnProperty.call(Object.prototype,id);
}

export function matchesWorkspace(cwd: unknown, workspace: string): cwd is string {
  return typeof cwd === 'string' && cwdMatchesProject(cwd,workspace) && cwdMatchesProject(workspace,cwd);
}

export function millis(value: unknown) {
  const ms = typeof value === 'string' ? Date.parse(value) : value;
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && ms <= 8640000000000000 ? ms : 0;
}

export function parseObject(value: unknown): Json | undefined {
  if (typeof value !== 'string') return;
  try {
    const row: unknown = JSON.parse(value);
    if (isRecord(row)) return row;
  } catch { /* A damaged line must not discard other valid messages. */ }
}

export function entries(dir: string, directories = false) {
  try {
    if (!isAbsolute(dir) || !fs.lstatSync(dir).isDirectory()) throw new Error('Unsafe history directory');
    return fs.readdirSync(dir,{withFileTypes:true})
      .filter(entry => directories ? entry.isDirectory() : entry.isFile()).map(entry => join(dir,entry.name));
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return [];
    throw error;
  }
}

// Bound all reads to the native directory, including intermediate directories
// such as Kimi's agents/main and OpenCode's part/<message-id>.
export function fileVersion(root: string, file: string) {
  const rel = relative(root,file);
  if (!isAbsolute(root) || !rel || rel === '..' || rel.startsWith('..'+sep) || isAbsolute(rel)
      || fs.realpathSync(file) !== resolve(fs.realpathSync(root),rel)) throw new Error('Unsafe history path');
  const stat = fs.lstatSync(file,{bigint:true});
  if (!stat.isFile() || stat.nlink !== 1n) throw new Error('Unsafe history source');
  return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
}

export async function readText(root: string, file: string, signal: AbortSignal) {
  const version = fileVersion(root,file);
  const data = await fs.promises.readFile(file,{encoding:'utf8',signal});
  if (version !== fileVersion(root,file)) throw new Error('History changed');
  return data;
}

export async function jsonLines(root: string, file: string, signal: AbortSignal) {
  const lines = (await readText(root,file,signal)).split(/\r?\n/);
  return lines.map(parseObject).filter(isRecord);
}
