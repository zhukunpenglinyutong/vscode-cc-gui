import { useCallback, useEffect, useRef, useState } from 'react';
import type { ResolvedFontConfig } from '../webview/src/types/uiFontConfig';
import { isRecord } from './pageState';

interface EditorFont { fontFamily: string; fontSize: number; lineSpacing: number }
interface Values {
  sendShortcut: 'enter' | 'cmdEnter';
  streamingEnabled: boolean;
  selectionActionsEnabled: boolean | null;
  autoOpenFileEnabled: boolean;
  loadHistoryOnStartup: boolean;
  historyLoadTimeoutSeconds: number;
  permissionDialogTimeoutSeconds: number;
  statusBarWidgetEnabled: boolean;
  commitGenerationEnabled: boolean;
  sessionGitRepositoryMatchingEnabled: boolean;
  language: string;
  ideTheme: 'dark' | 'light';
  editorFontConfig: EditorFont;
  uiFontConfig: ResolvedFontConfig;
  codeFontConfig: ResolvedFontConfig;
  nodePath: string;
  minNodeVersion: number;
  claudeCliPath: string;
  claudeConfigDir: string;
  workingDirectory: string;
}

type PathKey = 'nodePath' | 'claudeCliPath' | 'claudeConfigDir';
type Key = keyof Values | 'uiFont' | 'codeFont' | 'read';
type Pending = { key: Key; requestId: string; timer: number };

function editorFont(value: unknown): value is EditorFont {
  return isRecord(value) && typeof value.fontFamily === 'string'
    && Number.isFinite(value.fontSize) && Number.isFinite(value.lineSpacing);
}

function font(value: unknown): value is ResolvedFontConfig {
  return isRecord(value) && editorFont(value)
    && (value.mode === 'followEditor' || value.mode === 'customFile')
    && (value.effectiveMode === 'followEditor' || value.effectiveMode === 'customFile')
    && [value.customFontPath, value.displayName, value.warning].every(field => field === undefined || typeof field === 'string');
}

function valid(value: unknown): value is Values {
  return isRecord(value) && (value.sendShortcut === 'enter' || value.sendShortcut === 'cmdEnter')
    && (value.ideTheme === 'light' || value.ideTheme === 'dark')
    && (typeof value.selectionActionsEnabled === 'boolean' || value.selectionActionsEnabled === null)
    && editorFont(value.editorFontConfig) && font(value.uiFontConfig) && font(value.codeFontConfig)
    && ['nodePath', 'claudeCliPath', 'workingDirectory', 'claudeConfigDir', 'language'].every(key => typeof value[key] === 'string')
    && ['minNodeVersion', 'historyLoadTimeoutSeconds', 'permissionDialogTimeoutSeconds'].every(key => Number.isInteger(value[key]))
    && ['streamingEnabled', 'autoOpenFileEnabled', 'loadHistoryOnStartup', 'statusBarWidgetEnabled', 'commitGenerationEnabled',
      'sessionGitRepositoryMatchingEnabled'].every(key => typeof value[key] === 'boolean');
}

export function useBasicSettings() {
  const [values, setValues] = useState<Values>();
  const [draft, setDraft] = useState<Partial<Record<PathKey, string>>>({});
  const [nodeVersion, setNodeVersion] = useState<string>();
  const [busy, setBusy] = useState<Key>();
  const [error, setError] = useState('');
  const revision = useRef('');
  const pending = useRef<Pending | undefined>(undefined);

  const reset = useCallback((cancel = false) => {
    const item = pending.current;
    if (!item) return;
    pending.current = undefined;
    window.clearTimeout(item.timer);
    if (cancel) window.sendToJava?.('basic_settings:' + JSON.stringify({ key: 'cancel', requestId: item.requestId }));
  }, []);

  const send = useCallback((key: Key, value?: unknown) => {
    if (pending.current || (key !== 'read' && !revision.current)) return;
    const requestId = crypto.randomUUID();
    const fail = () => {
      if (pending.current?.requestId !== requestId) return;
      reset(true);
      setBusy(undefined);
      setError('failed');
      revision.current = '';
    };
    setBusy(key);
    setError('');
    pending.current = { key, requestId, timer: window.setTimeout(fail, 27000) };
    const payload = JSON.stringify({ key, value, requestId, revision: revision.current });
    if (!window.__ccguiRequest) return fail();
    void window.__ccguiRequest('basic_settings:' + payload).then(ok => { if (!ok) fail(); }, fail);
  }, [reset]);

  useEffect(() => {
    const reload = () => {
      reset(true);
      revision.current = '';
      send('read');
    };
    const receive = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (!isRecord(data)) return;
      if (data.type === 'basic_settings_changed' && !pending.current) return reload();
      const item = pending.current;
      if (!item || data.type !== 'basic_settings_result' || data.requestId !== item.requestId || data.key !== item.key) return;
      reset();
      setBusy(undefined);
      if (data.ok !== true || !valid(data.values) || typeof data.revision !== 'string' || !data.revision) {
        setError(typeof data.reason === 'string' && data.reason ? data.reason : 'failed');
        revision.current = '';
        return;
      }
      const key = item.key;
      if (key === 'nodePath' || key === 'claudeConfigDir' || key === 'claudeCliPath') {
        setDraft(prev => ({ ...prev, [key]: undefined }));
      }
      if (key === 'read' || key === 'nodePath') setNodeVersion(typeof data.nodeVersion === 'string' ? data.nodeVersion : undefined);
      revision.current = data.revision;
      setValues(data.values);
    };
    window.addEventListener('message', receive);
    window.addEventListener('ccgui-binding', reload);
    reload();
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('ccgui-binding', reload);
      reset(true);
    };
  }, [reset, send]);

  const change = (key: PathKey) => (text: string) => setDraft(prev => ({ ...prev, [key]: text }));
  const path = (key: PathKey) => draft[key] ?? values?.[key] ?? '';
  return { values, send, error, busy, change, path, nodeVersion };
}
