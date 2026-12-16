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
  sessionId?: string;
  title?: string;
}

function decode(text: string): DaemonPacket | undefined {
  let value: unknown;
  try { value = JSON.parse(text); } catch { return; }
  if (!isRecord(value)) return;
  const { id, type, event, line, stderr, done, success, cancelled, error, sessionId, title } = value;
  if (type === 'daemon' && typeof event === 'string') {
    if (event !== 'title_generated') return { type, event, id: '' };
    if (typeof id !== 'string' || typeof sessionId !== 'string' || typeof title !== 'string') return;
    return { type, event, id, sessionId, title };
  }
  if (typeof id !== 'string' || !id) return;
  if (type === 'heartbeat' || type === 'accepted') return { type, id };
  if (done === true && typeof success === 'boolean') {
    return { id, done, success, cancelled: cancelled === true, error: typeof error === 'string' ? error : undefined };
  }
  if (typeof line === 'string') return { id, line };
  if (typeof stderr === 'string') return { id, stderr };
}

/** The existing persistent channels have process-wide active turn state.
 * Give each binding its own daemon. Internal commands use a separate process. */
export class DaemonPool {
  private readonly retiring = new Set<Owner>();
  private readonly current = new Map<Owner, ChildProcess>();

  constructor(
    private readonly start: (owner: Owner) => ChildProcess | undefined,
    private readonly receive: (packet: DaemonPacket, owner: Owner) => void,
    private readonly exited: (owner: Owner) => void,
  ) {}

  pid(owner: ChatBinding) { return this.current.get(owner)?.pid; }

  // Settings apply to the next daemon. Do not kill a turn from a different tab.
  invalidate(busy: (owner: Owner) => boolean) {
    for (const owner of this.current.keys()) {
      if (busy(owner)) this.retiring.add(owner);
      else this.release(owner);
    }
  }

  idle(owner: Owner) {
    if (this.retiring.has(owner)) this.release(owner);
  }

  pids() {
    const ids = new Set<number>();
    for (const child of this.current.values()) if (child.pid) ids.add(child.pid);
    return ids;
  }

  write(owner: Owner, packet: object, start = true): boolean {
    let child = this.current.get(owner);
    if (!child && start) {
      try { child = this.start(owner); } catch { return false; }
      if (child) this.watch(owner, child);
    }
    if (!child?.stdin?.writable || child.killed) return false;
    try {
      child.stdin.write(JSON.stringify(packet) + '\n');
      return true;
    } catch {
      this.release(owner);
      this.exited(owner);
      return false;
    }
  }

  private watch(owner: Owner, child: ChildProcess) {
    this.current.set(owner, child);
    const active = () => this.current.get(owner) === child;
    const fail = () => {
      if (!active()) return;
      this.retiring.delete(owner);
      this.current.delete(owner);
      if (child.exitCode === null && !child.killed) child.kill();
      this.exited(owner);
    };
    child.once('error', fail);
    child.stdin?.on('error', fail);
    child.once('exit', fail);
    child.stderr?.resume();
    let buffer = '';
    child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (!active()) return;
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (!active()) return;
        const packet = decode(line);
        if (!packet) continue;
        try {
          this.receive(packet, owner);
        } catch {
          // A broken decoder must settle its own requests, never crash the extension host.
          fail();
        }
      }
    });
  }

  release(owner: Owner) {
    this.retiring.delete(owner);
    const child = this.current.get(owner);
    if (!child) return;
    this.current.delete(owner);
    const timeout = setTimeout(() => child.kill(), 3000);
    timeout.unref();
    child.once('exit', () => clearTimeout(timeout));
    if (child.stdin?.writable) child.stdin.write('{"method":"shutdown"}\n');
    else child.kill();
  }

  dispose() {
    for (const owner of this.current.keys()) {
      this.release(owner);
      this.exited(owner);
    }
  }
}
