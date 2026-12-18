import { cachedHistory, registerHistoryPages, requestEarlier, commitHistoryPage } from './historyPages';
import type { ClaudeMessage } from '../webview/src/types';
import { sent } from './testPage';
import i18next from '../webview/src/i18n/config';

it.each(['claude','codex','pi','gemini'])('preserves the live %s row across a dropped batch, retry, and scroll anchoring',provider=>{
  window.__ccguiCliModes = { pi:['default'], gemini:['default'] };
  const info = { pageId:'one',provider,sessionId:'demo',mode:'replace' as const,
    totalTurns:31,fromTurn:1,toTurn:31,loadedMessageCount:60,hasMore:true };
  const earlier = {...info,pageId:'two',mode:'prepend',fromTurn:0,toTurn:1,hasMore:false,loadedMessageCount:1};
  const live: ClaudeMessage = {type:'assistant',content:'live'};
  let rows = [live];
  const streamingMessageIndexRef = { current:0 };
  const container = document.createElement('div');
  container.scrollTop = 120;
  Object.defineProperty(container,'scrollHeight',{get:()=>rows.length*100});
  window.__prependedHistoryMessageCount = 0;
  const dispose = registerHistoryPages({
    currentProviderRef:{current:provider},currentSessionIdRef:{current:'demo'},isStreamingRef:{current:true},
    messagesContainerRef:{current:container},streamingMessageIndexRef,addToast:vi.fn(),t:i18next.t,
    setMessages: next => { rows = typeof next === 'function' ? next(rows) : next; },
  });
  const deliver = (detail:unknown) => window.dispatchEvent(new CustomEvent('ccgui-history',{detail}));
  const id = () => JSON.parse(sent.mock.calls.at(-1)?.[0].split('_page:')[1] ?? '{}').requestId;
  deliver({type:'history_window',info});
  expect(requestEarlier(info)).toBe(true);
  const first = {type:'history_part',requestId:id(),count:2,index:0,chunk:'[',info:earlier};
  deliver(first);
  deliver(first);
  expect(rows).toEqual([live]);
  expect(requestEarlier(info)).toBe(true);
  live.content+=' tail';
  deliver({...first,index:1,chunk:']'});
  const retry = {...first,requestId:id()};
  deliver(retry);
  deliver({...retry,index:1,chunk:'{"type":"user","content":"prompt","raw":{"uuid":"abc"}}]'});
  expect(rows[1]).toBe(live);
  expect(rows[1].content).toBe('live tail');
  expect(streamingMessageIndexRef.current).toBe(1);
  expect(window.__prependedHistoryMessageCount).toBe(1);
  commitHistoryPage(cachedHistory(provider) ?? null);
  expect(container.scrollTop).toBe(220);
  expect(window.sendToJava).toHaveBeenCalledWith(expect.stringContaining('history_render_complete:'));
  delete window.__ccguiCliModes;
  dispose?.();
});
