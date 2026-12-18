import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type * as vscode from 'vscode';
import { NodeDetector } from '../../nodeDetector';
import { getDshSettings } from './DshSettingsStore';
import { isRecord } from './fileUndoPlan';

// v0.7 reads the host endpoint from env. Cancellation must use the original
// turn's endpoint even if the user has since changed the connection settings.
export function dshEnvironment(params: Record<string, unknown>): NodeJS.ProcessEnv {
  const settings = getDshSettings();
  return {
    DSH_HOST: typeof params.dshHost === 'string' ? params.dshHost : settings.host,
    DSH_PORT: String(params.dshPort ?? settings.port),
    DSH_BIN: typeof params.dshBin === 'string' && params.dshBin ? params.dshBin : settings.bin || process.env.DSH_BIN,
    DSH_AUTO_START: String(params.dshAutoStart ?? settings.autoStart),
    __AI_BRIDGE_ENV_PROBED: '1',
    CCGUI_VSCODE_CLI: '1',
  };
}

const CHANNEL_SCRIPT = 'channel-manager.js';
const MAX_OUTPUT_CHARS = 4_000_000;
export interface DshCommandOptions {
  /** Extra stdin payload fields (e.g. cwd / sessionId). */
  payload?: Record<string, unknown>;
  signal?: AbortSignal;
  timeoutMs: number;
  maxOutputChars?: number;
}

export interface DshCommandResult {
  payload: Record<string, unknown> | null;
  error?: string;
}

/**
 * Run one read-only-or-lifecycle `dsh` channel command through a one-shot
 * channel-manager process and return its last JSON stdout object.
 */
export async function runDshBridgeCommand(
  context: vscode.ExtensionContext,
  command: string,
  options: DshCommandOptions,
): Promise<DshCommandResult> {
  if (options.signal?.aborted) return { payload: null, error: 'cancelled' };
  const node = NodeDetector.find(context);
  if (!node) {
    return { payload: null, error: 'Node.js executable not found' };
  }
  const bridgeDir = path.join(context.extensionPath, 'ai-bridge');
  const script = path.join(bridgeDir, CHANNEL_SCRIPT);
  if (!fs.existsSync(script)) {
    return { payload: null, error: 'channel-manager.js not found' };
  }

  const stdinPayload = options.payload ?? {};
  const env = { ...process.env, ...dshEnvironment(stdinPayload), DSH_USE_STDIN: 'true' };
  const maxOutput = options.maxOutputChars ?? MAX_OUTPUT_CHARS;

  return new Promise((resolve) => {
    let settled = false;
    let output = '';
    const child = cp.spawn(node, [script, 'dsh', command], {
      cwd: bridgeDir,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const finish = (result: DshCommandResult) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', cancel);
      clearTimeout(timer);
      if (child.exitCode === null && !child.killed) {
        try { child.kill('SIGKILL'); } catch { /* already gone */ }
      }
      resolve(result);
    };

    const cancel = () => finish({ payload: null, error: 'cancelled' });
    options.signal?.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(() => {
      finish({ payload: null, error: `Timed out running dsh ${command}` });
    }, options.timeoutMs);

    child.stdout?.on('data', (chunk) => {
      if (output.length < maxOutput) {
        output += chunk.toString();
        if (output.length > maxOutput) output = output.slice(0, maxOutput);
      }
    });
    child.stderr?.resume();
    child.on('error', () => finish({ payload: null, error: 'Cannot start DSH bridge. Check Node.js.' }));
    child.on('close', code => {
      const payload = (code ?? child.exitCode) === 0 ? extractJsonObject(output) : null;
      if (!payload) {
        finish({ payload: null, error: `No JSON output from dsh ${command}` });
        return;
      }
      finish({ payload });
    });

    child.stdin?.on('error', () => { /* child gone before stdin flush */ });
    child.stdin?.write(JSON.stringify(stdinPayload) + '\n');
    child.stdin?.end();
  });
}

/**
 * Extract the last well-formed JSON object from stdout lines (the channel
 * prints diagnostic lines before the result).
 */
export function extractJsonObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  const lines = raw.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{') || !line.endsWith('}')) continue;
    try {
      const obj: unknown = JSON.parse(line);
      if (isRecord(obj)) {
        return obj;
      }
    } catch {
      // skip non-JSON output line
    }
  }
  return null;
}
