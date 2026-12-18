import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeAiFeatureConfig } from '../webview/src/types/aiFeatureConfig';
import { isRecord } from './pageState';

export type AdvancedTab = 'permissions' | 'commit' | 'promptEnhancer';
export const ruleKeys = ['allow','ask','deny'] as const;
type Field = typeof ruleKeys[number] | 'global' | 'project';
type Texts = Partial<Record<Field,string>>;
type Job = { key:string; requestId:string; timer:ReturnType<typeof setTimeout> };

function decode(tab: AdvancedTab, values: unknown) {
  if (!isRecord(values)) return;
  const fields: Texts = {};
  if (tab === 'permissions') {
    for (const key of ruleKeys) {
      const rules = values[key];
      if (!Array.isArray(rules) || !rules.every(value => typeof value === 'string')) return;
      fields[key] = rules.join('\n');
    }
    return { fields };
  }
  if (tab === 'commit') {
    if (typeof values.globalPrompt !== 'string' || typeof values.projectPrompt !== 'string') return;
    fields.global = values.globalPrompt;
    fields.project = values.projectPrompt;
  }
  const { provider, models, effectiveProvider } = values;
  if (provider !== 'claude' && provider !== 'codex' && provider !== null) return;
  if (effectiveProvider !== 'claude' && effectiveProvider !== 'codex') return;
  if (!isRecord(models) || typeof models.claude !== 'string' || typeof models.codex !== 'string') return;
  const config = normalizeAiFeatureConfig({ provider,effectiveProvider,
    resolutionSource: provider ? 'manual' : 'auto', models:{claude:models.claude,codex:models.codex},
    availability:{claude:true,codex:true} });
  return {fields,config};
}

export function useAdvancedSettings(tab: AdvancedTab) {
  const [record,setRecord] = useState<ReturnType<typeof decode>>();
  const [draft,setDraft] = useState<Texts>({});
  const [error,setError] = useState('');
  const [busy,setBusy] = useState('');
  const [saved,setSaved] = useState(false);
  const pending = useRef<Job | null>(null);
  const revision = useRef<string | undefined>(undefined);
  const dirty = useRef(new Set<string>());

  const finish = useCallback((reason: string) => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = null;
    setError(reason);
    setBusy('');
  }, []);

  const send = useCallback((key:string, value?:unknown) => {
    if (pending.current) return;
    const requestId = crypto.randomUUID();
    setBusy(key);
    setSaved(false);
    const fail = () => {
      if (pending.current?.requestId !== requestId) return;
      window.sendToJava?.('advanced_settings:' + JSON.stringify({key:'cancel',requestId}));
      finish('timeout');
    };
    pending.current = {key,requestId,timer:setTimeout(fail,29000)};
    const payload = 'advanced_settings:' + JSON.stringify({key,value,requestId,tab,revision:revision.current});
    if (!window.__ccguiRequest) return fail();
    void window.__ccguiRequest(payload).then(ok => { if (!ok) fail(); },fail);
  }, [tab,finish]);

  useEffect(() => {
    function receive({data}:MessageEvent<unknown>) {
      const job = pending.current;
      if (!job || !isRecord(data) || data.type !== 'advanced_settings_result' || data.tab !== tab
        || data.requestId !== job.requestId || data.key !== job.key) return;
      if (data.ok !== true) return finish(typeof data.reason === 'string' ? data.reason : 'failed');
      const next = decode(tab,data.values);
      if (!next || typeof data.revision !== 'string') return finish('invalid');
      revision.current = data.revision;
      dirty.current.delete(job.key);
      const changed = Object.fromEntries(Object.entries(next.fields).filter(([key])=>!dirty.current.has(key)));
      setDraft(old=>({...old,...changed}));
      setRecord(next);
      setSaved(job.key !== 'read');
      finish('');
    }
    window.addEventListener('message',receive);
    send('read');
    return () => {
      window.removeEventListener('message',receive);
      const job = pending.current;
      if (job) {
        clearTimeout(job.timer);
        pending.current = null;
        window.sendToJava?.('advanced_settings:' + JSON.stringify({key:'cancel',requestId:job.requestId}));
      }
    };
  }, [tab,send,finish]);

  function edit(key: Field, value: string) {
    setSaved(false);
    dirty.current.add(key);
    setDraft(old=>({...old,[key]:value}));
  }
  return { record,draft,edit,busy,error,saved,send };
}
