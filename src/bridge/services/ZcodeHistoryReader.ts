import * as cp from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { NodeDetector } from '../../nodeDetector';

const CHANNEL_SCRIPT = 'channel-manager.js';
const PROVIDER = 'zcode';
const HISTORY_TIMEOUT_MS = 50_000;
const MAX_OUTPUT_CHARS = 8_000_000;
export interface ZcodeSessionListResult {
  success: boolean;
  sessions: Record<string, unknown>[];
  total?: number;
  sessionCount?: number;
  error?: string;
}

interface ZcodeCommandResult {
  payload: Record<string, unknown> | null;
  error?: string;
}

// JSON object rows from the channel payload: keep only plain objects.
const isJsonObjectRow = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
/**
 * Reads ZCode session history by querying the app-server through one-shot
 * channel-manager commands (`node channel-manager.js zcode listSessions |
 * getSessionMessages | deleteSession`).
 *
 * ZCode keeps its transcripts inside the desktop client's own storage — there
 * is no stable on-disk layout for the plugin to scan, so (unlike the
 * Grok/Omp readers) nothing here touches the filesystem directly. Each
 * command receives its parameters as a stdin JSON document (gated by
 * ZCODE_USE_STDIN=true) and prints a single result JSON line on stdout.
 */
export class ZcodeHistoryReader {
  constructor(private readonly context: vscode.ExtensionContext) {}

  /** Sessions for one project, shaped like the other CLI readers. */
  async getSessionsForProject(projectPath: string, signal?: AbortSignal): Promise<ZcodeSessionListResult> {
    const result = await this.runCommand('listSessions', { cwd: projectPath || '' },signal);
    if (!result.payload) {
      return {
        success: false,
        sessions: [],
        error: result.error || 'ZCode channel-manager returned no session list',
      };
    }
    const payload = result.payload;
    return {
      success: payload.success === true && payload.provider === 'zcode' && Array.isArray(payload.sessions),
      sessions: Array.isArray(payload.sessions) ? payload.sessions.filter(isJsonObjectRow) : [],
      total: typeof payload.total === 'number' ? payload.total : undefined,
      sessionCount: typeof payload.sessionCount === 'number' ? payload.sessionCount : undefined,
      error: typeof payload.error === 'string' ? payload.error : undefined,
    };
  }

  /** One session's messages in the Claude-shaped JSON object list. */
  async getSessionMessages(sessionId: string, cwd: string, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
    const id = String(sessionId || '').trim();
    if (!id) {
      return [];
    }
    const result = await this.runCommand('getSessionMessages', { sessionId: id, cwd: cwd || '' },signal);
    const payload = result.payload;
    if (!payload || payload.success !== true || !Array.isArray(payload.messages)
        || (payload.provider !== undefined && payload.provider !== PROVIDER)
        || (payload.sessionId !== undefined && payload.sessionId !== id)) {
      return [];
    }
    return payload.messages.filter(isJsonObjectRow);
  }

  /** Delete one session from the ZCode store; true when the command reports success. */
  async deleteSession(sessionId: string, cwd: string): Promise<boolean> {
    const id = String(sessionId || '').trim();
    if (!id) {
      return false;
    }
    const result = await this.runCommand('deleteSession', { sessionId: id, cwd: cwd || '' });
    return result.payload?.success === true;
  }

  /**
   * Run one `zcode` channel command through a one-shot channel-manager
   * process and return its last JSON stdout object (same spawn pattern as
   * CliModelsHandler / runDshBridgeCommand).
   */
  private runCommand(command: string, stdinPayload: Record<string, unknown>, signal?: AbortSignal): Promise<ZcodeCommandResult> {
    signal?.throwIfAborted();
    const node = NodeDetector.find(this.context);
    if (!node) {
      return Promise.resolve({ payload: null, error: 'Node.js executable not found' });
    }
    const bridgeDir = path.join(this.context.extensionPath, 'ai-bridge');
    const script = path.join(bridgeDir, CHANNEL_SCRIPT);
    if (!fs.existsSync(script)) {
      return Promise.resolve({ payload: null, error: 'channel-manager.js not found' });
    }

    // NOTE: executor form (not Promise.withResolvers) — the project tsconfig lib
    // is ES2020. Mirrors DshBridgeCommand.
    return new Promise<ZcodeCommandResult>((resolve) => {
      let settled = false;
      let output = '';

      const child = cp.spawn(node, [script, PROVIDER, command], {
        cwd: bridgeDir,
        env: { ...process.env, ZCODE_USE_STDIN: 'true', __AI_BRIDGE_ENV_PROBED:'1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      const cancel = () => finish({ payload:null, error:'Cancelled' });
      const finish = (result: ZcodeCommandResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort',cancel);
        if (child.exitCode === null && !child.killed) {
          try { child.kill('SIGKILL'); } catch { /* already gone */ }
        }
        resolve(result);
      };

      const timer = setTimeout(() => finish({payload:null,error:'ZCode history timed out'}), HISTORY_TIMEOUT_MS);
      signal?.addEventListener('abort',cancel,{once:true});

      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: Buffer | string) => {
        if (output.length < MAX_OUTPUT_CHARS) {
          output += chunk.toString();
          if (output.length > MAX_OUTPUT_CHARS) output = output.slice(0, MAX_OUTPUT_CHARS);
        }
      });
      child.stderr?.resume();
      child.on('error', () => finish({payload:null,error:'Cannot start ZCode history reader'}));
      child.on('close', code => {
        const payload = (code ?? child.exitCode) === 0 ? extractJsonObject(output) : null;
        finish({payload});
      });

      child.stdin?.on('error', () => { /* child gone before stdin flush */ });
      child.stdin?.write(JSON.stringify(stdinPayload) + '\n');
      child.stdin?.end();
    });
  }
}

/**
 * Extract the last well-formed JSON object from stdout lines (the channel
 * prints diagnostic lines before the result).
 */
function extractJsonObject(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  const lines = raw.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith('{') || !line.endsWith('}')) continue;
    try {
      const obj: unknown = JSON.parse(line);
      if (isJsonObjectRow(obj)) {
        return obj;
      }
    } catch {
      // skip non-JSON output line
    }
  }
  return null;
}
