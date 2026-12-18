import type { ClaudeMessage, CodexHistoryPageInfo } from '../webview/src/types';
import type { UseWindowCallbacksOptions } from '../webview/src/hooks/useWindowCallbacks';
import { isSessionTransitionPreparing } from '../webview/src/utils/sessionTransitionState';
import { isHumanUserMessage } from '../src/bridge/services/historyPrompt';

type Options = Pick<UseWindowCallbacksOptions, 'currentSessionIdRef' | 'currentProviderRef' | 'setMessages'
  | 'streamingMessageIndexRef' | 'isStreamingRef' | 'messagesContainerRef' | 'addToast' | 't'>;
type Info = CodexHistoryPageInfo & { provider: string };
let cliPage: Info | undefined;
export function cachedHistory(provider: string) {
  if (provider === 'claude') return window.__claudeHistoryPageInfo;
  if (provider === 'codex') return window.__codexHistoryPageInfo;
  return cliPage?.provider === provider ? cliPage : undefined;
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function validInfo(v: unknown): v is Info {
  return record(v) && typeof v.pageId === 'string' && !!v.pageId && typeof v.sessionId === 'string'
    && typeof v.provider === 'string'
    && (v.provider === 'claude' || v.provider === 'codex' || Object.hasOwn(window.__ccguiCliModes ?? {}, v.provider)) && (v.mode === 'prepend' || v.mode === 'replace')
    && typeof v.hasMore === 'boolean' && v.hasMore === (Number(v.fromTurn) > 0)
    && [v.totalTurns,v.fromTurn,v.toTurn,v.loadedMessageCount].every(n=>typeof n === 'number' && Number.isSafeInteger(n) && n >= 0)
    && Number(v.fromTurn) <= Number(v.toTurn) && Number(v.toTurn) <= Number(v.totalTurns);
}
function validRow(row: unknown): row is ClaudeMessage {
  return record(row) && ['user','assistant','system'].includes(String(row.type))
    && typeof row.content === 'string' && record(row.raw);
}

type Pending = { id: string; timer: number; current: Info; parts: string[]; count?: number; next?: Info };
let pending: Pending | undefined;
let anchor: { id: string; container: HTMLElement; top: number; height: number; node?: Element; y?: number } | undefined;
let failRead: (() => void) | undefined;

function cancel() {
  if (pending) window.clearTimeout(pending.timer);
  pending = undefined;
  failRead = undefined;
}

export function requestEarlier(info: CodexHistoryPageInfo) {
  if (!validInfo(info) || !window.__ccguiRequest || pending || !info.hasMore) return false;
  const { provider, sessionId, fromTurn: beforeTurn } = info;
  const requestId = crypto.randomUUID();
  const fail = () => {
    if (pending?.id !== requestId) return;
    cancel();
    window.dispatchEvent(new CustomEvent(provider+'-history-page-error', {detail:{sessionId}}));
  };
  failRead = fail;
  pending = { id: requestId, current: info, parts: [], timer: window.setTimeout(fail, 30000) };
  const payload = JSON.stringify({ provider, sessionId, beforeTurn, requestId });
  void window.__ccguiRequest('load_'+provider+'_history_page:'+payload).then(ok=>{ if (!ok) fail(); },fail);
  return true;
}

function publish(info: Info) {
  if (info.provider === 'claude') window.__claudeHistoryPageInfo = info;
  else if (info.provider === 'codex') window.__codexHistoryPageInfo = info;
  else cliPage = info;
  window.dispatchEvent(new CustomEvent(info.provider+'-history-page-info', {detail:info}));
}

function collect(data: Record<string, unknown>, info: Info, job: Pending) {
  const { count, index, chunk } = data;
  if (info.mode !== 'prepend' || info.toTurn !== job.current.fromTurn || info.totalTurns !== job.current.totalTurns
    || typeof count !== 'number' || !Number.isSafeInteger(count) || count <= 0 || typeof chunk !== 'string'
    || index !== job.parts.length || (job.count !== undefined && job.count !== count)
    || (job.next && JSON.stringify(job.next) !== JSON.stringify(info))) return failRead?.();
  job.count = count;
  job.next = info;
  job.parts.push(chunk);
  if (job.parts.length < count) return;
  let rows: unknown;
  try { rows = JSON.parse(job.parts.join('')); } catch { return failRead?.(); }
  if (!Array.isArray(rows) || !rows.every(validRow) || rows.length !== info.loadedMessageCount
    || rows.filter(isHumanUserMessage).length !== info.toTurn - info.fromTurn) return failRead?.();
  return rows;
}

function prepend(opts: Options, info: Info, rows: ClaudeMessage[]) {
  const container = opts.messagesContainerRef.current;
  const node = container?.querySelector('.collapsed-messages-indicator')?.nextElementSibling ?? undefined;
  if (container) anchor = { id: info.pageId, container, node, y: node?.getBoundingClientRect().top,
    height: container.scrollHeight, top: container.scrollTop };
  const count = window.__prependedHistoryMessageCount ?? 0;
  const index = opts.streamingMessageIndexRef.current;
  opts.setMessages(previous => {
    // Use captured offsets. React may evaluate this updater twice.
    window.__prependedHistoryMessageCount = count + rows.length;
    if (opts.isStreamingRef.current && index >= 0) opts.streamingMessageIndexRef.current = index + rows.length;
    return [...rows,...previous];
  });
  publish(info);
}

export function registerHistoryPages(opts: Options) {
  if (!window.__ccguiPageState) return;
  const reset = () => { cancel(); anchor = undefined; cliPage = undefined; };
  const receive = (event: Event) => {
    const data: unknown = event instanceof CustomEvent ? event.detail : undefined;
    if (!record(data) || !validInfo(data.info)) return;
    const { info } = data;
    if (info.provider !== opts.currentProviderRef.current || info.sessionId !== opts.currentSessionIdRef.current
      || isSessionTransitionPreparing()) return;
    if (data.type === 'history_window' && info.mode === 'replace') {
      reset();
      publish(info);
    } else if (pending && data.requestId === pending.id) {
      const rows = collect(data,info,pending);
      if (!rows) return;
      cancel();
      prepend(opts,info,rows);
    }
  };
  const error = () => opts.addToast(opts.t('history.loadFailed',{defaultValue:'Could not load earlier history. Please retry.'}),'error');
  const events = ['claude','codex', ...Object.keys(window.__ccguiCliModes ?? {})].map(id => id + '-history-page-error');
  for (const name of events) window.addEventListener(name,error);
  window.addEventListener('ccgui-history', receive);
  window.addEventListener('ccgui-binding',reset);
  return () => {
    reset();
    for (const name of events) window.removeEventListener(name,error);
    window.removeEventListener('ccgui-history',receive);
    window.removeEventListener('ccgui-binding',reset);
  };
}

export function commitHistoryPage(info: CodexHistoryPageInfo | null) {
  if (!window.__ccguiPageState || !validInfo(info)) return;
  if (anchor?.id === info.pageId) {
    const { container, node, y, top, height } = anchor;
    anchor = undefined;
    if (node?.isConnected && y !== undefined) container.scrollTop += node.getBoundingClientRect().top - y;
    else container.scrollTop = top + container.scrollHeight - height;
  }
  const payload = JSON.stringify({provider:info.provider,sessionId:info.sessionId,pageId:info.pageId});
  window.sendToJava?.('history_dom_committed:'+payload);
  window.sendToJava?.('history_render_complete:'+payload);
}
