import { fork, type ChildProcess } from 'child_process';
import { realpathSync } from 'fs';
import { homedir } from 'os';
import { join, isAbsolute } from 'path';
import * as vscode from 'vscode';
import { NodeDetector } from '../../nodeDetector';
import { claudeConfigDirectory } from './claudeConfigDirectory';
import { codexConfigDirectory } from './CodexSettingsStore';
import { cliHistoryRoot } from './CliHistoryFiles';
import { isRecord } from './fileUndoPlan';
import { callWindowArgs } from '../handlers/helpers';

export const usageSources = ['Claude','Codex','Gemini','Antigravity','DSH','OpenCode'];
type Job = { id: string; child: ChildProcess; timeout: NodeJS.Timeout };
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const terminal = ['failed','busy','done','error'];

function validRow(row: unknown) {
  if (!Array.isArray(row) || row.length !== 11) return false;
  const [source,hour,model,project,,,,,price,,known] = row;
  return usageSources.includes(source) && typeof hour === 'string' && /^20\d\d-\d\d-\d\dT([01]\d|2[0-3])$/.test(hour)
    && typeof model === 'string' && /^[\w.-]{0,100}$/.test(model)
    && typeof project === 'string' && /^[\p{L}\p{N} ._#-]{0,64}$/u.test(project)
    && row.slice(4,8).every(count) && (price === null || Number.isFinite(price) && price >= 0)
    && count(row[9]) && (known === 1 || known === 0);
}

// Restrict both the payload and the metadata returned from the external Node process.
function updateFor(raw: unknown) {
  if (!isRecord(raw) || typeof raw.phase !== 'string') return;
  const { phase, batch, updated, sources } = raw;
  if (phase === 'batch') {
    if (Array.isArray(batch) && batch.length <= 256 && batch.every(validRow)) return { phase, batch };
    return;
  }
  if (![...terminal,'find','cached','read','save'].includes(phase)) return;
  if (updated !== undefined && !count(updated)) return;
  const progress: Record<string,unknown> = {};
  if (sources !== undefined) {
    if (!isRecord(sources)) return;
    for (const [name,value] of Object.entries(sources)) {
      if (!usageSources.includes(name) || !isRecord(value)) return;
      const { total, done, failed, reason } = value;
      if (![total,done,failed].every(count)) return;
      progress[name] = {total,done,failed,...(reason === 'zstd' && {reason})};
    }
  }
  return { phase, updated, sources: progress };
}

function profileRoot(resolve: () => string) {
  let path: string;
  try { path = resolve(); }
  catch {
    // An invalid explicit profile excludes only its own sources. Never try a default account.
    return null;
  }
  if (!isAbsolute(path)) return null;
  try { return realpathSync(path); }
  catch {
    // Keep missing or inaccessible paths distinct. Discovery reports unreadable sources.
    return path;
  }
}

export class UsageJobs {
  private readonly jobs = new Map<vscode.Webview,Job>();
  constructor(private readonly context: vscode.ExtensionContext) {}

  start(view: vscode.Webview, id: string, source: unknown) {
    if (source !== undefined && (typeof source !== 'string' || !usageSources.includes(source))) return false;
    if (this.jobs.get(view)?.id === id) return true;
    this.stop(view);
    try {
      if (!vscode.workspace.isTrusted) throw new Error('untrusted');
      const execPath = NodeDetector.find(this.context);
      if (!execPath || !isAbsolute(execPath)) throw new Error('missing_node');
      const roots = {
        cache: join(this.context.globalStorageUri.fsPath,'usage'),
        codex: profileRoot(codexConfigDirectory), claude: profileRoot(claudeConfigDirectory),
        gemini: profileRoot(() => join(homedir(),'.gemini')),
        dsh: profileRoot(() => cliHistoryRoot('dsh')), opencode: profileRoot(() => cliHistoryRoot('opencode')),
      };
      const { HOME, USERPROFILE, SystemRoot, TMPDIR, TEMP, TMP, TZ, LANG } = process.env;
      const child = fork(join(this.context.extensionPath,'runtime/usage/job.mjs'),[],{
        execPath, execArgv: [], cwd: this.context.extensionPath, stdio: ['ignore','ignore','ignore','ipc'],
        env: { HOME, USERPROFILE, SystemRoot, TMPDIR, TEMP, TMP, TZ, LANG },
      });
      this.watch(view,id,child);
      child.send({roots,source});
    } catch {
      this.stop(view);
      callWindowArgs(view,'onUsageStatistics',[id,{phase:'failed'}]);
      return false;
    }
    return true;
  }

  private watch(view: vscode.Webview, id: string, child: ChildProcess) {
    const finish = (update: object = {phase:'failed'}) => {
      if (this.jobs.get(view)?.child !== child) return;
      this.stop(view);
      callWindowArgs(view,'onUsageStatistics',[id,update]);
    };
    const timeout = setTimeout(finish, 5 * 60000);
    this.jobs.set(view,{id,child,timeout});
    child.once('error', () => finish());
    child.once('exit', () => finish());
    child.on('message', (raw: unknown) => {
      if (this.jobs.get(view)?.child !== child) return;
      const update = updateFor(raw);
      if (!update || terminal.includes(update.phase)) return finish(update);
      timeout.refresh();
      callWindowArgs(view,'onUsageStatistics',[id,update]);
    });
  }

  pause(view: vscode.Webview) {
    const job = this.jobs.get(view);
    if (job && this.stop(view)) callWindowArgs(view,'onUsageStatistics',[job.id,{phase:'paused'}]);
  }

  stop(view: vscode.Webview, id?: string) {
    const job = this.jobs.get(view);
    if (!job || id !== undefined && id !== job.id) return false;
    this.jobs.delete(view);
    clearTimeout(job.timeout);
    job.child.kill();
    return true;
  }
}
