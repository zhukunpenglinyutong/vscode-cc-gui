import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { getTranscriptIdentity } from '../webview/src/utils/sessionTransitionState';
import { collectDropPathPayload, isAbsoluteFsPath, needsHostPathResolve } from './dropPathUtils';
import { isRecord } from './pageState';

interface Drop {
  owner: string;
  finish: () => void;
}

const pending = new Map<string, Drop>();
let serial = 0;

function receive(json: string) {
  let value: unknown;
  try { value = JSON.parse(json); } catch { return; }
  if (!isRecord(value) || typeof value.requestId !== 'string') return;
  const drop = pending.get(value.requestId);
  if (!drop) return;
  drop.finish();
  if (drop.owner !== getTranscriptIdentity()) return;
  if (!Array.isArray(value.paths) || !value.paths.every((path: unknown): path is string =>
    typeof path === 'string' && !/[\r\n]/.test(path) && isAbsoluteFsPath(path))) return;
  window.insertFileReferencesAtCursor?.(value.paths);
}

/** The input's own attachment scope retires a drop upon submission or session replacement. */
export function insertDroppedReferences(data: DataTransfer, signal: AbortSignal): boolean {
  if (signal.aborted) return false;
  const payload = collectDropPathPayload(data);
  if (!needsHostPathResolve(payload)) {
    if (!payload.absolutePaths.length) return false;
    window.insertFileReferencesAtCursor?.(payload.absolutePaths);
    return true;
  }
  window.onDropPathsResolved = receive;
  const requestId = 'drop-' + ++serial;
  function finish() {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', finish);
    pending.delete(requestId);
    if (!pending.size && window.onDropPathsResolved === receive) delete window.onDropPathsResolved;
  }
  const timer = window.setTimeout(finish, 5000);
  pending.set(requestId, { owner: getTranscriptIdentity(), finish });
  signal.addEventListener('abort', finish, { once: true });
  if (!sendBridgeEvent('resolve_drop_paths', JSON.stringify({ requestId, ...payload }))) finish();
  return true;
}
