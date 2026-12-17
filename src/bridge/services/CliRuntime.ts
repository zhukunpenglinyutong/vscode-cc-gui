import { spawn, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import { delimiter, dirname, isAbsolute, join } from 'path';
import { createInterface } from 'readline';
import { cliEnvironment } from '../../cli/cliProbe';
import { getCliToolDefinition, type CliToolDefinition } from '../../cli/cliTools';
import type { ChatBinding } from './ChatSessions';
import { CliStream } from './CliStream';
import { cliQuota } from './CliRuntimeQuota';
import type { DaemonPacket, DaemonPool } from './DaemonPool';
import { dshEnvironment } from './DshBridgeCommand';
import { isRecord } from './fileUndoPlan';

type Data = Record<string, unknown>;
interface Send { id: string; method: string; params: Data; confirm?: boolean }
interface Turn {
  owner: ChatBinding;
  stream: CliStream;
  child?: ChildProcess;
  cancel?: () => Promise<boolean>;
  stopping?: Promise<boolean>;
}

function terminate(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return false;
  // Let the one-shot adapter cancel its child group and release attachments.
  const timer = setTimeout(() => child.kill('SIGKILL'), 6500);
  timer.unref();
  child.once('close', () => clearTimeout(timer));
  if (process.platform === 'win32' && child.pid) {
    const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => child.kill());
    killer.once('close', code => { if (code) child.kill(); });
    return true;
  }
  return child.kill();
}

function environment(tool: CliToolDefinition, bin: string, node: string, params: Data): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, ...cliEnvironment(tool.id, bin),
    PATH: dirname(node) + delimiter + (process.env.PATH ?? ''),
    [tool.id.toUpperCase() + '_USE_STDIN']: 'true' };
  if (tool.id === 'omp') {
    delete env.PI_CODING_AGENT_DIR;
    delete env.PI_CODING_AGENT_SESSION_DIR;
  }
  if (tool.id === 'dsh') Object.assign(env, dshEnvironment({ ...params, dshBin: bin }));
  return env;
}

function quotaPayload(output: string): unknown {
  try { return JSON.parse(output); } catch { return; }
}

/** A binding owns a daemon OR a one-shot child. Only the registered request
 * can forward frames, regardless of which document is currently focused. */
export class CliRuntime {
  private readonly turns = new Map<string, Turn>();
  private readonly reads = new Map<string, { owner: ChatBinding; settle: (data?: unknown) => void }>();

  constructor(
    private readonly pool: DaemonPool,
    private readonly root: string,
    private readonly node: () => string | undefined,
    private readonly ipc: (owner: ChatBinding) => NodeJS.ProcessEnv,
    private readonly receive: (packet: DaemonPacket) => void,
    private readonly cancelDsh: (payload: Data) => Promise<unknown>,
  ) {}

  write(owner: ChatBinding, request: Send) {
    const { provider } = owner;
    const { id, method, params } = request;
    const tool = getCliToolDefinition(provider);
    if (!tool || method !== provider + '.send' || this.turns.has(id)) return false;
    const bin = params.cliPath;
    if (typeof bin !== 'string' || !isAbsolute(bin)) return false;
    const stream = new CliStream(id, tool.runtime === 'daemon', this.receive);
    const turn: Turn = { owner, stream };
    this.turns.set(id, turn);
    try {
      if (tool.runtime === 'daemon') {
        if (this.pool.write(owner, { id, method, params: { ...params, turnId: id } })) return true;
      } else if (this.startOnce(tool, bin, turn, id, params)) return true;
    } catch {
      // The sender rejects before acceptance. Never include spawn arguments in diagnostics.
    }
    this.finish(id);
    return false;
  }

  private startOnce(tool: CliToolDefinition, bin: string, turn: Turn, id: string, params: Data) {
    const node = this.node();
    if (!node) return false;
    const { owner, stream } = turn;
    const input = { ...params, approvalMode: params.ompApprovalMode, preset: params.dshPreset };
    const env = { ...environment(tool, bin, node, params), ...this.ipc(owner) };
    const child = spawn(node, [join(this.root, 'ai-bridge', 'channel-manager.js'), tool.id, 'send'], {
      env, cwd: owner.cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    turn.child = child;
    if (tool.id === 'dsh') {
      const { dshHost, dshPort } = params;
      turn.cancel = async () => {
        const sessionId = stream.sessionId;
        if (!sessionId) return terminate(child);
        try {
          const result = await this.cancelDsh({ dshHost, dshPort, dshBin: bin, dshAutoStart: false, sessionId });
          return isRecord(result) && result.success === true && result.provider === 'dsh' && result.sessionId === sessionId;
        } finally {
          // A second cancel via SIGTERM could stop the next client on this shared host.
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        }
      };
    }
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', line => {
      if (this.turns.get(id) === turn && !turn.stopping) stream.read(line);
    });
    let failed = false;
    const fail = () => { failed = true; if (!child.killed) terminate(child); };
    child.once('error', fail);
    child.stdin.on('error', fail);
    lines.on('error', fail);
    child.once('close', code => {
      if (this.turns.get(id) !== turn) return;
      turn.child = undefined;
      stream.done(code === 0 && !failed, !!turn.stopping);
    });
    child.stdin.end(JSON.stringify(input) + '\n');
    return true;
  }

  packet(owner: ChatBinding, packet: DaemonPacket) {
    const { id, done, line } = packet;
    const read = this.reads.get(id);
    if (read?.owner === owner && done) return read.settle(packet.success ? packet.result : undefined);
    const turn = this.turns.get(id);
    if (turn?.owner !== owner) return;
    if (done) turn.stream.done(packet.success === true, packet.cancelled || !!turn.stopping);
    else if (!turn.stopping && line) turn.stream.read(line);
    else if (packet.stderr?.includes('[SEND_ERROR]')) turn.stream.read('[SEND_ERROR]');
  }

  async abort(owner: ChatBinding, id: string): Promise<boolean> {
    const turn = this.turns.get(id);
    if (turn?.owner !== owner || turn.stopping) return false;
    if (turn.child) {
      turn.stopping = turn.cancel ? turn.cancel().catch(() => false) : Promise.resolve(terminate(turn.child));
    } else {
      turn.stopping = this.pool.control(owner, {
        id: randomUUID(), method: 'cli.abortTurn', params: { provider: owner.provider, turnId: id },
      });
    }
    return turn.stopping;
  }

  finish(id: string) {
    const turn = this.turns.get(id);
    if (!turn) return;
    if (turn.child && !turn.stopping) void this.abort(turn.owner, id);
    this.turns.delete(id);
  }

  release(owner: ChatBinding) {
    for (const [id, turn] of this.turns) {
      if (turn.owner !== owner) continue;
      if (!turn.stopping) void this.abort(owner, id);
      this.finish(id);
    }
    for (const read of this.reads.values()) if (read.owner === owner) read.settle();
  }

  quota(owner: ChatBinding, bin: string): Promise<Data> {
    const { provider, model, cwd } = owner;
    const tool = getCliToolDefinition(provider);
    if (!tool?.quota || !isAbsolute(bin)) return Promise.resolve(cliQuota(provider, model, null));
    return new Promise(resolve => {
      const id = randomUUID();
      let child: ChildProcess | undefined;
      const settle = (data?: unknown) => {
        if (!this.reads.delete(id)) return;
        clearTimeout(timer);
        if (child) terminate(child);
        if (provider === 'grok') this.pool.expireRead(owner, id);
        resolve(cliQuota(provider, model, data));
      };
      const timer = setTimeout(settle, provider === 'gemini' ? 38000 : 20000);
      this.reads.set(id, { owner, settle });
      try {
        if (provider === 'grok') {
          if (!this.pool.write(owner, { id, method: 'grok.getPlanUsage', params: { cwd, ephemeral: true } })) settle();
          return;
        }
        const node = this.node();
        if (!node) return settle();
        const args = provider === 'omp' ? [join(this.root, 'ai-bridge/channel-manager.js'), 'omp', 'getPlanUsage']
          : [join(this.root, 'ai-bridge/services/gemini/quota-probe.js')];
        const probe = spawn(node, args, { env: environment(tool, bin, node, {}), cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
        child = probe;
        let output = '';
        probe.stdout.setEncoding('utf8').on('data', chunk => {
          output += chunk;
          if (output.length > 262144) settle();
        });
        probe.once('error', () => settle());
        probe.stdout.on('error', () => settle());
        probe.stdin.on('error', () => settle());
        probe.once('close', code => settle(code === 0 ? quotaPayload(output) : undefined));
        probe.stdin.end(provider === 'omp' ? JSON.stringify({ model }) : '');
      } catch {
        settle();
      }
    });
  }
}
