import ReactDOM from 'react-dom/client';
import { act, waitFor } from '@testing-library/react';
import { mountHost } from './stream.fixture.mjs';
import { createRequire } from 'node:module';

const { loadHost } = createRequire(import.meta.url)('../scripts/test/load-host.mjs');
const pages = process.env.BENCH_PAGED === 'true'
  ? loadHost('src/bridge/services/HistoryTurns.ts') : undefined;
const provider = process.env.BENCH_PROVIDER === 'codex' ? 'codex' : 'claude';
const percentile = (samples: number[], p: number) => [...samples].sort((a,b)=>a-b)[Math.ceil(samples.length*p)-1];

function message(index: number, content: string) {
  const type = index % 2 ? 'assistant' : 'user';
  return { type, content, raw: { type, uuid: 'id'+index, message: { role: type, content: [{ type:'text', text: content }] },
    ...(provider === 'codex' ? { codexItemId: 'item'+index, codexSnapshot:true, codexAuthoritative:true } : {}) },
    timestamp: new Date(1700000000000+index*1000).toISOString() };
}
let sequence = 1;
async function cycle(turns: number) {
  const rows = Array.from({length:turns*2+1}, (_,i)=>message(i, 'sample-'+i+'-end'));
  await act(async () => { window.clearMessages?.(++sequence); window.setSessionId?.('stress'); });
  const start = performance.now();
  const tail = pages ? new pages.HistoryTurns(rows).recent : rows;
  await act(async () => {
    window.updateMessages?.(JSON.stringify(tail), ++sequence);
    window.historyLoadComplete?.(tail.length);
  });
  const area = document.querySelector<HTMLElement>('.messages-container');
  if (!area?.textContent?.includes('sample-'+turns*2+'-end')) throw Error('restore failed');
  const restore = performance.now()-start;
  for (let i=0;i<4;i++) {
    const reveal = document.querySelector<HTMLElement>('.collapsed-messages-indicator');
    if (!reveal) throw Error('missing reveal');
    await act(async () => reveal.click());
  }
  const updates: number[] = [], intervals: number[] = [];
  let peak = process.memoryUsage().heapUsed, content = '';
  for (let i=0;i<30;i++) {
    const before = performance.now();
    content += ' step'+i+'x';
    await act(async () => {
      window.updateMessageTail?.(JSON.stringify([message(turns*2+1,content)]),tail.length,++sequence);
      area.scrollTop = i < 15 ? 15-i : i-15;
      area.dispatchEvent(new Event('scroll'));
    });
    if (!area.textContent?.includes(content.trim())) throw Error('tail mismatch '+i);
    updates.push(performance.now()-before);
    await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    intervals.push(performance.now()-before);
    peak = Math.max(peak,process.memoryUsage().heapUsed);
  }
  return { restore, updates, intervals, peak };
}
it('measures only simulated scroll intervals and React commits', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  window.__CCGUI_DRAFT_CACHE_KEY__='stress';
  window.__INITIAL_TAB_PROVIDER__=provider;
  window.__CCGUI_PAGE_CONTEXT_READY__=true;
  const root=vi.spyOn(ReactDOM,'createRoot');
  const host=mountHost(window);
  try {
    await act(async()=>{ await import('../webview/src/main'); });
    await waitFor(()=>expect(host.events).toContain('frontend_ready'));
    for(const turns of [1000,10000]) {
      await cycle(turns);
      const samples = [await cycle(turns),await cycle(turns),await cycle(turns)];
      console.log('STRESS',JSON.stringify({ provider, turns, paged:!!pages,
        restore:percentile(samples.map(x=>x.restore),.5),
        updateP95:percentile(samples.flatMap(x=>x.updates),.95),
        scrollP95:percentile(samples.flatMap(x=>x.intervals),.95),
        heapMiB:Math.max(...samples.map(x=>x.peak))/1048576 }));
    }
  } finally {
    act(()=>root.mock.results[0]?.value.unmount());
    root.mockRestore();
    host.dispose();
  }
},180000);
