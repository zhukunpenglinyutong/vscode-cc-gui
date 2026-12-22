import { cachedHistory, registerHistoryPages, requestEarlier, commitHistoryPage } from './historyPages';
import type { ClaudeMessage } from '../webview/src/types';
import { sent } from './testPage';
import i18next from '../webview/src/i18n/config';

const serialized = JSON.stringify([{ type:'user', content:'prompt', raw:{ uuid:'abc' } }]);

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
  const first = {type:'history_part',requestId:id(),count:2,index:0,chunk:'[',serializedChars:serialized.length,info:earlier};
  deliver(first);
  deliver({...first,chunk:'!'});
  expect(rows).toEqual([live]);
  expect(requestEarlier(info)).toBe(true);
  live.content+=' tail';
  deliver({...first,index:1,chunk:']'});
  const retry = {...first,requestId:id()};
  deliver(retry);
  deliver({...retry,index:1,chunk:serialized.slice(1)});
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

it('reassembles reordered Codex chunks once and keeps the live tail through a conflicting retry', () => {
  const info = { pageId:'first', provider:'codex', sessionId:'demo', mode:'replace' as const,
    totalTurns:31, fromTurn:1, toTurn:31, loadedMessageCount:60, hasMore:true };
  const earlier = { ...info, pageId:'older', mode:'prepend', fromTurn:0, toTurn:1, hasMore:false, loadedMessageCount:1 };
  const live: ClaudeMessage = { type:'assistant', content:'live' };
  let rows = [live];
  const error = vi.fn();
  const dispose = registerHistoryPages({
    currentProviderRef:{current:'codex'},currentSessionIdRef:{current:'demo'},isStreamingRef:{current:true},
    messagesContainerRef:{current:null},streamingMessageIndexRef:{current:0},addToast:error,t:i18next.t,
    setMessages: next => { rows = typeof next === 'function' ? next(rows) : next; },
  });
  const deliver = (detail:unknown) => window.dispatchEvent(new CustomEvent('ccgui-history',{detail}));
  const start = () => {
    expect(requestEarlier(info)).toBe(true);
    return JSON.parse(sent.mock.calls.at(-1)?.[0].split('_page:')[1] ?? '{}').requestId;
  };
  try {
    deliver({type:'history_window',info});
    vi.useFakeTimers();
    const tail = {type:'history_part',requestId:start(),count:2,index:1,chunk:']',serializedChars:serialized.length,info:earlier};
    deliver(tail);
    deliver(tail);
    expect(error).toHaveBeenCalledTimes(0);
    deliver({...tail,chunk:'invalid'});
    expect(error).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([live]);
    expect(cachedHistory('codex')).toEqual(info);
    const truncated = { ...tail, requestId:start(), serializedChars:serialized.length + 1 };
    deliver(truncated);
    deliver({...truncated,index:0,chunk:serialized.slice(0,-1)});
    expect(error).toHaveBeenCalledTimes(2);
    expect(rows).toEqual([live]);
    const incomplete = { ...tail, requestId:start() };
    deliver(incomplete);
    vi.advanceTimersByTime(30000);
    expect(error).toHaveBeenCalledTimes(3);
    expect(rows).toEqual([live]);
    expect(cachedHistory('codex')).toEqual(info);
    const retry = {...tail,requestId:start()};
    deliver(retry);
    live.content += ' tail';
    deliver({...tail,index:0,chunk:'invalid'});
    const first = {...retry,index:0,chunk:serialized.slice(0,-1)};
    deliver(first);
    deliver(first);
    expect(rows).toEqual([expect.objectContaining({content:'prompt'}),live]);
    expect(cachedHistory('codex')).toEqual(earlier);
  } finally {
    dispose?.();
    vi.useRealTimers();
  }
});
