import { renderHook, act } from '@testing-library/react';
import { useState } from 'react';
import type { HistoryData } from '../webview/src/types';
import { useSessionManagement } from '../webview/src/hooks/useSessionManagement';
import { regenerateTitle } from './historyAnnotations';
import { sent } from './testPage';
import i18next from '../webview/src/i18n/config';

function useActions() {
  const [historyData,setHistoryData] = useState<HistoryData|null>({success:true, provider:'codex',
    sessions:[{title:'one',sessionId:'s',listId:'listed',provider:'codex'}]});
  const hooks = useSessionManagement({
    historyData,setHistoryData,currentSessionId:null,currentProvider:'codex',messages:[],loading:false,
    setRegeneratingTitleSessionIds:vi.fn(),setMessages:vi.fn(),setCurrentView:vi.fn(),setCurrentSessionId:vi.fn(),
    setCustomSessionTitle:vi.fn(),setUsagePercentage:vi.fn(),setUsageUsedTokens:vi.fn(),setUsageMaxTokens:vi.fn(),
    setStatus:vi.fn(),setLoading:vi.fn(),setIsThinking:vi.fn(),setStreamingActive:vi.fn(),
    clearToasts:vi.fn(),addToast:vi.fn(),t:i18next.t,
  });
  return {...hooks,row:historyData?.sessions?.[0]};
}

it('keeps a favorite pending until a receipt for this page arrives',async()=>{
  const {result}=renderHook(useActions);
  let accept: (value:boolean) => void;
  sent.mockReturnValueOnce(new Promise(resolve => { accept = resolve; }));
  act(()=>{ result.current.toggleFavoriteSession('s'); result.current.toggleFavoriteSession('s'); });
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent.mock.calls[0][0]).toContain('"listId":"listed"');
  expect(result.current.row?.isFavorited).toBeUndefined();
  window.__ccguiBinding=2;
  await act(async()=>accept(true));
  expect(result.current.row?.isFavorited).toBeUndefined();
  await act(async()=>result.current.toggleFavoriteSession('s'));
  expect(result.current.row?.isFavorited).toBe(true);
  sent.mockResolvedValueOnce(false);
  await act(async()=>result.current.updateHistoryTitle('s','rejected'));
  expect(result.current.row?.title).toBe('one');
});

it('pairs the generated title with a single request for this session',async()=>{
  sent.mockImplementation(async line=>{
    const request = JSON.parse(line.slice(line.indexOf(':')+1));
    const reply = (fields:object) => window.dispatchEvent(new CustomEvent('ccgui-history-title',{detail:{...request,...fields}}));
    reply({title:'new'});
    reply({sessionId:'wrong',title:'bad'});
    reply({requestId:'stale',title:'late'});
    return true;
  });
  expect(await regenerateTitle('s','listed')).toBe('new');
});
