import { abortCurrentTurn, setPermissionModePersistent } from '../services/claude/persistent-query-service.js';
import {
  abortCurrentTurn as grokAbortCurrentTurn,
  setPermissionModePersistent as grokSetPermissionModePersistent,
} from '../services/grok/persistent-acp-service.js';
import {
  abortCurrentTurn as zcodeAbortCurrentTurn,
  setPermissionModePersistent as zcodeSetPermissionModePersistent,
} from '../services/zcode/persistent-zcode-service.js';
import { setPermissionModePersistent as geminiSetPermissionModePersistent } from '../services/gemini/persistent-agy-service.js';

const permissionHandlers = new Map([
  ['claude.setPermissionMode', setPermissionModePersistent],
  ['grok.setPermissionMode', grokSetPermissionModePersistent],
  ['zcode.setPermissionMode', zcodeSetPermissionModePersistent],
  ['gemini.setPermissionMode', geminiSetPermissionModePersistent],
]);

export function dispatchRuntimeControl(request, context, activeRequest) {
  if (request.method === 'abort' || request.method === 'cli.abortTurn') {
    abortCurrentRequest(request, context, activeRequest);
    return true;
  }
  if (request.method === 'gemini.abortTurn') {
    context.geminiSends.get(request.params?.turnId)?.abort();
    context.writeRawLine({ id: request.id || '0', done: true, success: true });
    return true;
  }
  const handler = permissionHandlers.get(request.method);
  if (!handler) return false;
  setPermissionMode(request, handler, context);
  return true;
}

// A stop must never fan out to other providers. Codex has its own
// channelId/sessionEpoch control and cannot be interrupted by a keyless abort.
async function abortCurrentRequest(request, { writeRawLine, cliSends }, active) {
  const id = request.id || '0';
  const reply = success => writeRawLine({ id, done: true, success });
  const { targetRequestIds, turnId, provider } = request.params ?? {};
  const cliStop = request.method === 'cli.abortTurn';
  const target = cliStop ? turnId : active?.id;
  if (typeof target !== 'string' || !target) return reply(false);
  if (!cliStop && targetRequestIds !== undefined
      && (!Array.isArray(targetRequestIds) || !targetRequestIds.includes(target))) return reply(false);

  const send = cliSends.get(target);
  if (cliStop && (!send || typeof provider !== 'string' || send.method !== provider + '.send')) return reply(false);
  try {
    if (send) {
      if (send.controller.signal.aborted) return reply(false);
      send.controller.abort();
      // Queued sends have no native turn. Gemini listens to the signal itself.
      if (active?.id === target && active.method === send.method) {
        if (send.method === 'grok.send') await grokAbortCurrentTurn();
        if (send.method === 'zcode.send') await zcodeAbortCurrentTurn();
      }
    } else if (active?.method === 'claude.send' || active?.method === 'claude.sendWithAttachments') {
      await abortCurrentTurn();
    } else {
      return reply(false);
    }
    reply(true);
  } catch {
    reply(false);
  }
}

// Live permission-mode switch bypasses the command queue: it targets the
// runtime backing the in-progress turn and must apply before that turn's
// next tool call. Queuing it behind the turn's own processRequest would
// defer the switch until the turn ends, defeating the purpose. Like abort,
// it runs fire-and-forget and emits its own done signal via writeRawLine.
function setPermissionMode(request, handler, { writeRawLine, writeError }) {
  const id = request.id || '0';
  const isClaude = request.method === 'claude.setPermissionMode';
  const label = isClaude ? 'setPermissionMode' : request.method;
  if (!request.id && (isClaude || request.method === 'grok.setPermissionMode')) {
    // Without a real request id the done signal carries id='0', which the
    // Java side has no pending handler for — it would silently drop the
    // signal and only surface via the 10s timeout. Warn so this is visible.
    writeError(
      `[daemon] ${label} arrived without request.id; done signal may be orphaned\n`,
      'utf8'
    );
  }
  handler(request.params || {})
    .then((status) => {
      if (request.method === 'gemini.setPermissionMode') {
        writeRawLine({ id, done: true, success: true, result: { status } });
      } else {
        writeRawLine({ id, done: true, success: true });
      }
    })
    .catch((e) => {
      writeError(`[daemon] ${label} error: ${e.message}\n`, 'utf8');
      writeRawLine({ id, done: true, success: false, error: e.message || String(e) });
    });
}
