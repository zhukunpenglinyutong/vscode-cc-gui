import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isRecord } from '../../../../vscode-webview/pageState';
import type { HistorySessionSummary } from '../../types';

type Row = { type: 'user' | 'assistant'; content: string };

function isRow(value: unknown): value is Row {
  return isRecord(value) && (value.type === 'user' || value.type === 'assistant') && typeof value.content === 'string';
}

// Only plain text crosses this boundary. The active chat, permission handlers,
// tool components and file ledger must never receive a sibling transcript.
function useRepositoryPreview(session: HistorySessionSummary) {
  const { provider, sessionId, cwd } = session;
  const [rows, setRows] = useState<Row[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [request, setRequest] = useState<{ cursor: string | null }>({ cursor: null });
  useEffect(() => {
    const requestId = crypto.randomUUID();
    const generation = window.__ccguiBinding;
    let active = true;
    const finish = () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener('message', receive);
    };
    const fail = () => {
      if (!active) return;
      finish();
      setFailed(true);
      setLoading(false);
    };
    const receive = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (!active || generation !== window.__ccguiBinding || !isRecord(data) || data.type !== 'repository_history_page'
          || data.provider !== provider || data.sessionId !== sessionId || data.cwd !== cwd || data.requestId !== requestId) return;
      const { rows, cursor } = data;
      if (!Array.isArray(rows) || !rows.every(isRow)
          || !(cursor === null || typeof cursor === 'string' && cursor && cursor !== request.cursor)) return fail();
      finish();
      setRows(previous => [...rows, ...previous]);
      setCursor(cursor);
      setLoading(false);
    };
    const timer = window.setTimeout(fail, 30000);
    window.addEventListener('message', receive);
    const payload = JSON.stringify({ requestId, sessionId, provider, cwd, cursor: request.cursor });
    void window.__ccguiRequest?.('read_repository_history:' + payload).then(ok => { if (!ok) fail(); }, fail);
    return finish;
  }, [provider, sessionId, cwd, request]);

  function earlier() {
    setFailed(false);
    setLoading(true);
    setRequest({ cursor });
  }
  return { rows, cursor, earlier, loading, failed };
}

export function RepositoryPreview({ session, close }: { session: HistorySessionSummary; close: () => void }) {
  const { t } = useTranslation();
  const { rows, cursor, earlier, loading, failed } = useRepositoryPreview(session);
  const label = useId();
  const body = useRef<HTMLDivElement>(null);
  const previousHeight = useRef(0);

  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    element.scrollTop += element.scrollHeight - previousHeight.current;
    previousHeight.current = element.scrollHeight;
  }, [rows]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', escape);
    window.addEventListener('ccgui-binding', close);
    window.addEventListener('ccgui-refresh-history', close);
    return () => {
      window.removeEventListener('keydown', escape);
      window.removeEventListener('ccgui-binding', close);
      window.removeEventListener('ccgui-refresh-history', close);
    };
  }, [close]);

  return <div className="confirm-dialog-overlay" onClick={close}>
    <section className="confirm-dialog" role="dialog" aria-modal="true" aria-labelledby={label}
      style={{ display: 'flex', flexDirection: 'column', width: 'min(100%, 800px)', maxWidth: '100%',
        maxHeight: '100%', overflowY: 'auto', overflowWrap: 'anywhere' }}
      onClick={event => event.stopPropagation()}>
      <header className="confirm-dialog-header">
        <h3 className="confirm-dialog-title" id={label}>{t('history.repositoryReadOnly')}</h3>
        <code dir="ltr" style={{ whiteSpace: 'pre-wrap' }}>{session.cwd}</code>
      </header>
      {loading && <div role="status">{t('common.loading')}</div>}
      {failed && <div role="alert">{t('history.repositoryFailed')}</div>}
      {!loading && (cursor || failed) && <button type="button" className="history-toolbar-btn" onClick={earlier}>
        {t(failed ? 'startupHistory.retry' : 'history.loadMore')}
      </button>}
      <div className="confirm-dialog-body" ref={body} style={{ overflowY: 'auto', maxHeight: '60vh' }}>
        {!loading && !failed && !rows.length && <p>{t('history.repositoryEmpty')}</p>}
        {rows.map(({ type, content }, index) => <article key={rows.length - index}>
          <strong>{t(type === 'user' ? 'history.repositoryUser' : 'history.repositoryAssistant')}</strong>
          <p dir="auto" style={{ whiteSpace: 'pre-wrap' }}>{content}</p>
        </article>)}
      </div>
      <footer className="confirm-dialog-footer">
        <button className="confirm-dialog-button cancel-button" type="button" onClick={close} autoFocus>
          {t('common.close')}
        </button>
      </footer>
    </section>
  </div>;
}
