import { randomUUID } from 'crypto';
import type { ChildProcess } from 'child_process';
import type { ChatBinding } from './ChatSessions';
import { isRecord } from './fileUndoPlan';

type Owner = ChatBinding | undefined;
export interface DaemonPacket {
  id: string;
  type?: string;
  event?: string;
  line?: string;
  stderr?: string;
  done?: boolean;
  success?: boolean;
  cancelled?: boolean;
  error?: string;
  code?: string;
  sessionId?: string;
  title?: string;
  result?: unknown;
  details?: Record<string, unknown>;
}

function decode(text: string): DaemonPacket | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return; }
  if (!isRecord(value)) return;
  const { id, type, event, line, stderr, done, success, cancelled, aborted, error, sessionId, title, result } = value;
  if (type === 'daemon' && typeof event === 'string') {
    // v0.7 emits follow-ups and titles independently of any foreground request.
    if (event === 'title_generated' && (typeof sessionId !== 'string' || typeof title !== 'string')) return;
    return { type, event, id: typeof id === 'string' ? id : '', details: value,
      sessionId: typeof sessionId === 'string' ? sessionId : undefined,
      title: typeof title === 'string' ? title : undefined };
  }
  if (typeof id !== 'string' || !id) return;
  if (type === 'heartbeat' || type === 'accepted') return { type, id };
  if (done === true && typeof success === 'boolean') {
    return { id, done, success, result, cancelled: cancelled === true || aborted === true,
      code: typeof value.code === 'string' ? value.code : undefined,
      error: typeof error === 'string' ? error : undefined };
  }
  if (typeof line === 'string') return { id, line };
  if (typeof stderr === 'string') return { id, stderr };
}

interface Connection {
  child: ChildProcess;
  startedAt: number;
  observation?: { id: string; work: string; view: object };
  owner: Owner;
  pending: Set<string>;
  confirmations: Set<string>;
  controls: Map<string, (acknowledged: boolean) => void>;
  lastToken: number;
  idleToken?: number;
}

// These out-of-band commands have their own lifetimes on the owning turn.
// A dropped probe must not keep an otherwise idle SDK alive indefinitely.
const outOfBand = new Set(['codex.steer', 'codex.getCapabilities', 'claude.cancelSideQuestion', 'cli.abortTurn', 'claude.getCapabilities', 'claude.steer', 'claude.abortTurn', 'claude.setPermissionMode']);

function busy(connection: Connection) {
  return connection.pending.size || connection.controls.size || connection.owner?.followUpId;
}

function retire(child: ChildProcess, message?: object) {
  if (child.exitCode != null || child.signalCode != null) return;
  // An active SDK call may keep the daemon's shutdown command queued.
  const timeout = setTimeout(() => child.kill('SIGKILL'), 5000);
  timeout.unref();
  child.once('exit', () => clearTimeout(timeout));
  child.once('close', () => clearTimeout(timeout));
  try {
    if (message && child.stdin?.writable) child.stdin.end(JSON.stringify(message) + '\n');
    else if (!child.killed) child.kill();
  } catch {
    child.kill();
  }
}

/** One active binding per daemon. Process identity fences off late output
 * even when a replacement starts before the previous child finishes exiting. */
export class DaemonPool {
  private readonly retiring = new Set<Owner>();
  private readonly current = new Map<Owner, Connection>();

  constructor(
    private readonly start: (owner: Owner) => ChildProcess | undefined,
    private readonly receive: (packet: DaemonPacket, owner: Owner) => void,
    private readonly exited: (owner: Owner) => void,
  ) {}

  pid(owner: ChatBinding) { return this.current.get(owner)?.child.pid; }

  describe(owner: ChatBinding) {
    const connection = this.current.get(owner);
    if (!connection?.child.pid) return null;
    const { child, pending, controls, startedAt } = connection;
    const view = owner.page.view;
    // Reused PIDs and a new turn on the same daemon both invalidate a confirmation.
    const work = JSON.stringify([[...pending], [...controls.keys()], owner.followUpId, owner.sessionId]);
    if (connection.observation?.work !== work || connection.observation.view !== view) {
      connection.observation = { id: randomUUID(), work, view };
    }
    return { id: connection.observation.id, pid: child.pid, provider: owner.provider,
      startedAt, activeRequestCount: pending.size + Number(!!owner.followUpId) };
  }

  stopObserved(owner: ChatBinding, id: string, pid: number) {
    const connection = this.current.get(owner);
    const current = this.describe(owner);
    if (!connection || !current || current.id !== id || current.pid !== pid || connection.child.killed) return false;
    const { child } = connection;
    if (!child.kill()) return false;
    this.fail(connection);
    // A signal only acknowledges delivery. Watch the exact child, including
    // the pool's five-second forced shutdown, before confirming completion.
    return new Promise<boolean>(resolve => {
      const exited = () => finish(true);
      const timer = setTimeout(() => finish(false), 7000);
      function finish(ok: boolean) {
        clearTimeout(timer);
        child.off('exit', exited);
        child.off('close', exited);
        resolve(ok);
      }
      child.once('exit', exited);
      child.once('close', exited);
      if (child.exitCode != null || child.signalCode != null) exited();
    });
  }

  // Settings apply to the next daemon. Do not kill a turn from a different tab.
  invalidate(busy: (owner: Owner) => boolean) {
    for (const owner of this.current.keys()) {
      if (busy(owner)) this.retiring.add(owner);
      else this.release(owner);
    }
  }

  idle(owner: Owner) {
    const connection = this.current.get(owner);
    if (connection && this.retiring.has(owner) && !busy(connection)) this.release(owner);
  }

  pids() {
    const ids = new Set<number>();
    for (const { child } of this.current.values()) if (child.pid) ids.add(child.pid);
    return ids;
  }

  /** A terminal send and a native Stop have independent outcomes. Wait for
   * the control's own done envelope, even if the send has already ended. */
  control(owner: ChatBinding, request: {
    id: string; method: 'claude.abortTurn'; params: { runtimeSessionEpoch: string; sessionId: string };
  } | {
    id: string; method: 'cli.abortTurn'; params: { provider: ChatBinding['provider']; turnId: string };
  }): Promise<boolean> {
    const connection = this.current.get(owner);
    const { id } = request;
    if (!connection || connection.pending.has(id) || connection.controls.has(id)) return Promise.resolve(false);
    return new Promise(resolve => {
      const pending = [...connection.pending];
      const followUp = owner.followUpId;
      // The original send can finish before its Stop receipt. Never retire
      // a daemon reused for another request or a new background turn.
      const timer = setTimeout(() => {
        if (owner.followUpId !== followUp || pending.length !== connection.pending.size
            || pending.some(key => !connection.pending.has(key))) {
          finish(false);
          this.idle(owner);
        } else this.fail(connection);
      }, 10000);
      timer.unref();
      const finish = (acknowledged: boolean) => {
        clearTimeout(timer);
        connection.controls.delete(id);
        resolve(acknowledged);
      };
      connection.controls.set(id, finish);
      if (!this.write(owner, request, false)) finish(false);
    });
  }

  write(owner: Owner, packet: object, start = true): boolean {
    let connection = this.current.get(owner);
    if (!connection && start) {
      try {
        const child = this.start(owner);
        if (child) connection = this.watch(owner, child);
      } catch {
        return false;
      }
    }
    if (!connection) return false;
    const { child, pending, confirmations } = connection;
    try {
      if (!child.stdin?.writable || child.killed) {
        this.fail(connection);
        return false;
      }
      if (isRecord(packet) && typeof packet.id === 'string' && packet.method !== 'heartbeat' && packet.method !== 'status') {
        if (connection.idleToken) this.respondToIdle(connection, false);
        if (typeof packet.method === 'string' && !outOfBand.has(packet.method)) {
          connection.observation = undefined;
          pending.add(packet.id);
        }
        if (packet.confirm === true && (packet.method === 'claude.send' || packet.method === 'claude.sendWithAttachments')) {
          confirmations.add(packet.id);
        }
      }
      child.stdin.write(JSON.stringify(packet) + '\n');
      return true;
    } catch {
      this.fail(connection);
      return false;
    }
  }

  expireRead(owner: ChatBinding, id: string) {
    this.current.get(owner)?.pending.delete(id);
  }

  private fail(connection: Connection, exited = false) {
    const { owner, child } = connection;
    if (this.current.get(owner) !== connection) return;
    this.retiring.delete(owner);
    this.current.delete(owner);
    for (const finish of connection.controls.values()) finish(false);
    if (!exited) retire(child);
    this.exited(owner);
  }

  private respondToIdle(connection: Connection, approve: boolean) {
    const { owner, child, idleToken: token } = connection;
    if (!token || this.current.get(owner) !== connection) return;
    connection.idleToken = undefined;
    if (approve) {
      // Detach synchronously. The next writer must create a new child.
      this.retiring.delete(owner);
      this.current.delete(owner);
      retire(child, { method: 'idle_shutdown_ack', params: { token } });
    } else {
      child.stdin?.write(JSON.stringify({ method: 'idle_shutdown_cancel', params: { token } }) + '\n');
    }
  }

  private deliver(connection: Connection, packet: DaemonPacket) {
    const { id, type, line } = packet;
    if (type === 'daemon' && packet.event === 'idle_shutdown_request') {
      const token = packet.details?.token;
      if (typeof token !== 'number' || !Number.isSafeInteger(token) || token <= connection.lastToken) return;
      connection.lastToken = connection.idleToken = token;
      // Drain this stdout batch before ACK. Concurrent work cancels the token.
      queueMicrotask(() => {
        if (connection.idleToken !== token) return;
        try { this.respondToIdle(connection, !busy(connection)); }
        catch { this.fail(connection); }
      });
      return;
    }
    if (packet.done) {
      connection.pending.delete(id);
      const finish = connection.controls.get(id);
      if (finish) {
        finish(packet.success === true);
        if (!connection.pending.size) this.idle(connection.owner);
        return;
      }
    }
    if (packet.done || type === 'accepted') connection.confirmations.delete(id);
    // v0.7 emits this marker after SDK setup and validation, immediately
    // before enqueueing the user message. A stdin write isn't an acceptance.
    if (line === '[MESSAGE_START]' && connection.confirmations.delete(id)) {
      this.receive({ id, type: 'accepted' }, connection.owner);
      return;
    }
    this.receive(packet, connection.owner);
  }

  private watch(owner: Owner, child: ChildProcess): Connection {
    const connection: Connection = {
      child, owner, startedAt: Date.now(), pending: new Set(), confirmations: new Set(), controls: new Map(), lastToken: 0,
    };
    this.current.set(owner, connection);
    const fail = () => this.fail(connection);
    child.once('error', fail);
    child.stdin?.on('error', fail);
    child.stdout?.on('error', fail);
    child.stdout?.once('end', fail);
    const exited = () => this.fail(connection, true);
    child.once('exit', exited);
    child.once('close', exited);
    child.stderr?.on('error', fail).resume();
    let buffer = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (this.current.get(owner) !== connection) return;
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (this.current.get(owner) !== connection) return;
        const packet = decode(line);
        if (!packet) continue;
        try {
          this.deliver(connection, packet);
        } catch {
          fail();
        }
      }
    });
    return connection;
  }

  release(owner: Owner) {
    this.retiring.delete(owner);
    const connection = this.current.get(owner);
    if (!connection) return;
    this.current.delete(owner);
    for (const finish of connection.controls.values()) finish(false);
    retire(connection.child, { method: 'shutdown' });
  }

  dispose() {
    for (const owner of this.current.keys()) {
      this.release(owner);
      this.exited(owner);
    }
  }
}
