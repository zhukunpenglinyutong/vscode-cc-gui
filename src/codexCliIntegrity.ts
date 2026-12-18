import { execFile } from 'child_process';
import { homedir } from 'os';
import { isAbsolute, join } from 'path';

export const CODEX_MIN = '0.146.0';
export const cliErrors = {
  missing: 'Codex CLI not found. Install the official Codex CLI or check CODEX_BIN.',
  old: 'Update Codex CLI to ' + CODEX_MIN + ' or newer and retry.',
  failed: 'Cannot start Codex CLI. Check Node.js, executable permissions and the platform package.',
};

export type CodexProbe = { status: 'ready'; version: string; command: string[]; preview?: true }
  | { status: keyof typeof cliErrors; version?: string; command?: string[]; preview?: true };

function decode(text: string): CodexProbe {
  const result: unknown = JSON.parse(text);
  if (result === null) return { status: 'missing' };
  if (typeof result === 'object' && result && 'command' in result && 'versionLine' in result) {
    const { command, versionLine } = result;
    const match = typeof versionLine === 'string' ? /^codex-cli\s+(\d+\.\d+\.\d+)(-\S+)?$/.exec(versionLine) : null;
    const version = match?.[1];
    if (version && Array.isArray(command) && command.length > 0 && command.length <= 2 &&
      command.every((entry: unknown) => typeof entry === 'string' && isAbsolute(entry))) {
      const [major, minor] = version.split('.').map(Number);
      const status = !major && minor < Number(CODEX_MIN.split('.')[1]) ? 'old' : 'ready';
      return match?.[2] ? { status, version, command, preview: true } : { status, version, command };
    }
  }
  return { status: 'failed' };
}

/** Probe with the same external Node as the daemon, outside the project's cwd.
 * Keep argv intact for legacy installations launched through Node. */
export function probeCodex(extension: string, node?: string, env = process.env): Promise<CodexProbe> {
  if (!node) return Promise.resolve({ status: 'failed' });
  const script = join(extension, 'ai-bridge/services/codex/codex-cli-probe.js');
  return new Promise(resolve => {
    execFile(node, [script, '--json'], {
      cwd: env.HOME || homedir(), env, timeout: 12000, maxBuffer: 65536, windowsHide: true,
    }, (error, stdout) => {
      if (!error) {
        try { return resolve(decode(stdout)); } catch { /* Invalid probe output cannot authorize a launch. */ }
      }
      resolve({ status: 'failed' });
    });
  });
}
