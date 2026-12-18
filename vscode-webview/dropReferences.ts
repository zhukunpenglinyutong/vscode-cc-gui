import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { getTranscriptIdentity } from '../webview/src/utils/sessionTransitionState';
import { collectDropPathPayload, isAbsoluteFsPath, needsHostPathResolve } from './dropPathUtils';
import { isRecord } from './pageState';

interface Drop {
  owner: string;
  timer: number;
  current: () => boolean;
}

const pending = new Map<string, Drop>();
let serial = 0;

function receive(json: string) {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return; }
  if (!isRecord(value) || typeof value.requestId !== 'string') return;
  const drop = pending.get(value.requestId);
  if (!drop) return;
  window.clearTimeout(drop.timer);
  pending.delete(value.requestId);
  if (!drop.current() || drop.owner !== getTranscriptIdentity()) return;
  if (!Array.isArray(value.paths) || !value.paths.every((path: unknown): path is string =>
    typeof path === 'string' && !/[\r\n]/.test(path) && isAbsoluteFsPath(path))) return;
  window.insertFileReferencesAtCursor?.(value.paths);
}

function disposeDrops() {
  for (const drop of pending.values()) window.clearTimeout(drop.timer);
  pending.clear();
  if (window.onDropPathsResolved === receive) delete window.onDropPathsResolved;
}

/** The input's own attachment scope retires a drop upon submission or session replacement. */
export function insertDroppedReferences(data: DataTransfer, current: () => boolean): boolean {
  const payload = collectDropPathPayload(data);
  if (!needsHostPathResolve(payload)) {
    if (!payload.absolutePaths.length) return false;
    window.insertFileReferencesAtCursor?.(payload.absolutePaths);
    return true;
  }
  window.onDropPathsResolved = receive;
  window.addEventListener('pagehide', disposeDrops, { once: true });
  const requestId = 'drop-' + ++serial;
  const timer = window.setTimeout(() => pending.delete(requestId), 5000);
  pending.set(requestId, { owner: getTranscriptIdentity(), timer, current });
  if (!sendBridgeEvent('resolve_drop_paths', JSON.stringify({ requestId, ...payload }))) {
    window.clearTimeout(timer);
    pending.delete(requestId);
  }
  return true;
}
