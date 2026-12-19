import { execFile } from 'child_process';
import { homedir } from 'os';
import { isAbsolute, join } from 'path';
import { CODEX_MIN, CODEX_PROBE_TIMEOUT_MS, parseCodexVersion } from '../ai-bridge/services/codex/codex-cli-version.js';

export { CODEX_MIN };

export type CodexProbe = { status: 'ready' | 'old'; version: string; command: string[]; preview?: true }
  | { status: 'missing' | 'failed'; version?: never; command?: string[]; preview?: never };

export function codexInstalled(cli: CodexProbe): boolean {
  return cli.status === 'ready' || cli.status === 'old';
}

export function codexCliMessage(cli: CodexProbe, language = 'en'): string {
  const zh = language.startsWith('zh');
  switch (cli.status) {
    case 'ready': return 'Codex CLI ' + cli.version;
    case 'old': return zh
      ? `检测到 Codex CLI ${cli.version}，需要 ${CODEX_MIN} 或更高版本。请在「供应商管理 → CLI」核对路径，升级后重新检测。`
      : `Detected Codex CLI ${cli.version}. Update Codex CLI to ${CODEX_MIN} or newer. Check the path in Provider Management → CLI.`;
    case 'missing': return zh
      ? '未找到 Codex CLI。请安装官方 Codex CLI 或检查 CODEX_BIN 路径。'
      : 'Codex CLI not found. Install the official Codex CLI or check CODEX_BIN.';
    case 'failed': return zh
      ? '无法启动 Codex CLI。请检查 Node.js、CODEX_BIN 路径和执行权限。'
      : 'Cannot start Codex CLI. Check Node.js, CODEX_BIN and executable permissions.';
  }
}

function validCommand(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 2 &&
    value.every((entry: unknown) => typeof entry === 'string' && isAbsolute(entry) && !/[\0\r\n]/.test(entry));
}

function decode(text: string): CodexProbe {
  const result: unknown = JSON.parse(text);
  if (result === null) return { status: 'missing' };
  if (typeof result !== 'object' || !('command' in result) || !validCommand(result.command)) return { status: 'failed' };
  const { command } = result;
  if ('failed' in result) return { status: 'failed', command };
  const parsed = 'versionLine' in result && parseCodexVersion(result.versionLine);
  return parsed ? { ...parsed, command } : { status: 'failed' };
}

/** Probe with the same external Node as the daemon, outside the project's cwd.
 * Keep argv intact for legacy installations launched through Node. */
export function probeCodex(extension: string, node?: string, env = process.env): Promise<CodexProbe> {
  if (!node) return Promise.resolve({ status: 'failed' });
  const script = join(extension, 'ai-bridge/services/codex/codex-cli-probe.js');
  return new Promise(resolve => {
    execFile(node, [script, '--json'], {
      cwd: env.HOME || homedir(), env, timeout: CODEX_PROBE_TIMEOUT_MS, maxBuffer: 65536, windowsHide: true,
    }, (error, stdout) => {
      if (!error) {
        try { return resolve(decode(stdout)); } catch { /* Invalid probe output cannot authorize a launch. */ }
      }
      resolve({ status: 'failed' });
    });
  });
}
