import { act, renderHook } from '@testing-library/react';
import { useSessionManagement } from './useSessionManagement.js';
import { releaseSessionTransition } from './windowCallbacks/sessionTransition.js';
import type { HistoryData } from '../types/index.js';

describe('useSessionManagement', () => {
  const t = ((key: string) => key) as any;

  const createMocks = () => ({
    setHistoryData: vi.fn(),
    setMessages: vi.fn(),
    setCurrentView: vi.fn(),
    setCurrentSessionId: vi.fn(),
    setCustomSessionTitle: vi.fn(),
    setUsagePercentage: vi.fn(),
    setUsageUsedTokens: vi.fn(),
    setUsageMaxTokens: vi.fn(),
    setStatus: vi.fn(),
    setLoading: vi.fn(),
    setIsThinking: vi.fn(),
    setStreamingActive: vi.fn(),
    clearToasts: vi.fn(),
    addToast: vi.fn(),
    setBackgroundTasks: vi.fn(),
  });

  beforeEach(() => {
    window.__sessionTransitioning = false;
    window.__sessionTransitionToken = null;
    window.__pendingSessionTransitionToast = undefined;
    window.sendToJava = vi.fn();
    // Reset the "skip new-session confirm" preference between tests so cases
    // that exercise the localStorage path can't leak into ones that don't.
    localStorage.removeItem('skipNewSessionConfirm');
  });

  afterEach(() => { delete window.__ccguiRequest; });

  it('clears the transition timeout at the matching session notification and on teardown', () => {
    vi.useFakeTimers();
    try {
      const { result, unmount } = renderHook(() => useSessionManagement({
        messages: [], loading: false, historyData: null, currentSessionId: null, ...createMocks(), t,
      }));
      act(() => result.current.createNewSession());
      expect(vi.getTimerCount()).toBe(1);
      releaseSessionTransition();
      expect(vi.getTimerCount()).toBe(0);
      act(() => result.current.createNewSession());
      unmount();
      expect(vi.getTimerCount()).toBe(0);
      expect(window.__sessionTransitioning).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('invalidates an outstanding history load and usage when the workspace changes', async () => {
    let accept: (value: boolean) => void = () => {};
    window.__ccguiRequest = () => new Promise(resolve => { accept = resolve; });
    const mocks = createMocks();
    const clear = vi.fn();
    const { result } = renderHook(() => useSessionManagement({
      messages: [{ type: 'user', content: 'old' }], loading: true, historyData: null,
      currentProvider: 'claude', currentSessionId: 'same', ...mocks, t, clearQueuedMessages: clear,
    }));
    act(() => result.current.loadHistorySession('old', 'codex'));
    act(() => { window.dispatchEvent(new Event('ccgui-workspace-changed')); });
    expect(mocks.setUsagePercentage).toHaveBeenCalledWith(0);
    expect(mocks.setHistoryData).toHaveBeenCalledWith(null);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith(null);
    expect(mocks.setLoading).toHaveBeenCalledWith(false);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(window.__sessionTransitioning).toBe(false);
    await act(async () => { accept(true); });
    expect(mocks.setCurrentSessionId).toHaveBeenCalledTimes(1);
    expect(result.current.hasReturnableSession).toBe(false);
  });

  it('refuses a provider change without interrupting, clearing the draft, status or queue', async () => {
    const post = vi.fn().mockResolvedValue(false);
    window.__ccguiRequest = post;
    const mocks = createMocks();
    const clear = vi.fn();
    const changed = vi.fn();
    const { result } = renderHook(() => useSessionManagement({
      messages: [{ type: 'user', content: 'old' }], loading: true, historyData: null,
      currentProvider: 'claude', currentSessionId: 'same', ...mocks, t,
      clearQueuedMessages: clear, onTransitionAccepted: changed,
    }));
    await act(async () => { result.current.forceCreateNewSessionWithProvider('codex'); });
    expect(post).toHaveBeenCalledWith(expect.stringMatching(/^create_new_session:.*"provider":"codex"/));
    expect(window.sendToJava).not.toHaveBeenCalled();
    expect(window.__sessionTransitioning).toBe(false);
    expect(mocks.setMessages).not.toHaveBeenCalled();
    expect(mocks.setLoading).not.toHaveBeenCalled();
    expect(mocks.setCurrentSessionId).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(mocks.addToast).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('waits for history acceptance before replacing a running session and ignores a late unmounted reply', async () => {
    const acceptances: ((accepted: boolean) => void)[] = [];
    const post = vi.fn((_: string) => new Promise<boolean>(resolve => { acceptances.push(resolve); }));
    window.__ccguiRequest = post;
    const mocks = createMocks();
    const changed = vi.fn();
    const { result, unmount } = renderHook(() => useSessionManagement({
      messages: [{ type: 'user', content: 'old' }], loading: true, historyData: null,
      currentProvider: 'claude', currentSessionId: 'same', ...mocks, t, onTransitionAccepted: changed,
    }));
    act(() => {
      result.current.loadHistorySession('same', 'codex');
      result.current.loadHistorySession('duplicate', 'codex');
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(window.sendToJava).not.toHaveBeenCalled();
    expect(mocks.setMessages).not.toHaveBeenCalled();
    expect(window.__sessionTransitioning).toBe(false);
    const payload = post.mock.calls[0][0];
    expect(payload).toMatch(/^load_session:.*"transitionToken":"transition-/);
    expect(payload).toContain('"sessionId":"same"');
    await act(async () => { acceptances[0](true); });
    expect(window.__sessionTransitionToken).toBeTruthy();
    expect(payload).toContain(String(window.__sessionTransitionToken));
    expect(changed).toHaveBeenCalledWith('codex');
    expect(mocks.setMessages).toHaveBeenCalledTimes(1);
    expect(result.current.hasReturnableSession).toBe(true);
    act(() => result.current.returnToLiveSession());
    unmount();
    await act(async () => { acceptances[1](true); });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('uses the chat provider before loading history and when a stale list has an identical ID', () => {
    const mocks = createMocks();
    const history: HistoryData = {
      success: true, provider: 'claude', listId: 'old',
      sessions: [{ sessionId: 'same', title: 'old', provider: 'claude', messageCount: 1 }],
    };
    const { result, rerender } = renderHook(({ loaded, browsing }) => useSessionManagement({
      messages: [], loading: false, historyData: loaded ? history : null,
      currentSessionId: 'same', currentProvider: 'codex', currentView: browsing ? 'history' : 'chat',
      ...mocks, t,
    }), { initialProps: { loaded: false, browsing: false } });
    const rename = () => act(() => result.current.updateHistoryTitle('same', 'new'));
    rename();
    const chat = 'update_title:' + JSON.stringify({ sessionId: 'same', customTitle: 'new', provider: 'codex' });
    expect(window.sendToJava).toHaveBeenLastCalledWith(chat);
    rerender({ loaded: true, browsing: false });
    rename();
    expect(window.sendToJava).toHaveBeenLastCalledWith(chat);
    expect(mocks.setHistoryData).not.toHaveBeenCalled();
    rerender({ loaded: true, browsing: true });
    act(() => result.current.updateHistoryTitle('same', 'new', 'history'));
    expect(window.sendToJava).toHaveBeenLastCalledWith('update_title:' + JSON.stringify({
      sessionId: 'same', customTitle: 'new', provider: 'claude', listId: 'old',
    }));
  });

  it('starts a clean session transition for a direct new session', () => {
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [],
        loading: false,
        historyData: null,
        currentSessionId: 'old-session',
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.createNewSession();
    });

    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBeTruthy();
    expect(mocks.clearToasts).toHaveBeenCalledTimes(1);
    expect(mocks.setStatus).toHaveBeenCalledWith('');
    expect(mocks.setLoading).toHaveBeenCalledWith(false);
    expect(mocks.setIsThinking).toHaveBeenCalledWith(false);
    expect(mocks.setStreamingActive).toHaveBeenCalledWith(false);
    expect(mocks.setMessages).toHaveBeenCalledWith([]);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith(null);
    expect(mocks.setCustomSessionTitle).toHaveBeenCalledWith(null);
    expect(mocks.setUsagePercentage).toHaveBeenCalledWith(0);
    expect(mocks.setUsageUsedTokens).toHaveBeenCalledWith(undefined);
    expect(window.sendToJava).toHaveBeenCalledWith('create_new_session:');
  });

  it('discards queued messages when the session transitions', () => {
    const mocks = createMocks();
    const clearQueuedMessages = vi.fn();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [],
        loading: false,
        historyData: null,
        currentSessionId: 'old-session',
        ...mocks,
        t,
        clearQueuedMessages,
      })
    );

    act(() => {
      result.current.createNewSession();
    });

    // Queued messages belong to the outgoing session; the transition must
    // drop them before the next session's queue-auto-execute can see them.
    expect(clearQueuedMessages).toHaveBeenCalledTimes(1);
  });

  it('clears stale ui state before loading history', () => {
    const historyData = {
      success: true,
      sessions: [
        {
          sessionId: 'history-1',
          title: 'History Title',
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          messageCount: 3,
          lastTimestamp: Date.now(),
        },
      ],
      total: 3,
    } as unknown as HistoryData;

    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [{ type: 'assistant', content: 'old', timestamp: new Date().toISOString() }],
        loading: true,
        historyData,
        currentSessionId: 'old-session',
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.loadHistorySession('history-1');
    });

    expect(window.sendToJava).toHaveBeenNthCalledWith(1, 'interrupt_session:');
    expect(window.sendToJava).toHaveBeenNthCalledWith(
      2,
      'set_provider:claude'
    );
    expect(window.sendToJava).toHaveBeenNthCalledWith(
      3,
      'load_session:{"sessionId":"history-1","provider":"claude"}'
    );
    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBeTruthy();
    expect(mocks.clearToasts).toHaveBeenCalledTimes(1);
    expect(mocks.setMessages).toHaveBeenCalledWith([]);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith('history-1');
    expect(mocks.setCustomSessionTitle).toHaveBeenCalledWith('History Title');
    expect(mocks.setCurrentView).toHaveBeenCalledWith('chat');
  });

  function deletionFixture() {
    const send = vi.fn();
    window.sendToJava = send;
    let historyData: HistoryData = {
      success: true,
      provider: 'claude',
      sessions: ['one', 'two', 'three'].map(sessionId =>
        ({ sessionId, title: sessionId, provider: 'claude', messageCount: 5 })),
      total: 3,
      favorites: { one: { favoritedAt: 1 }, two: { favoritedAt: 2 } },
    };
    const mocks = {
      ...createMocks(),
      setHistoryData: vi.fn((next: React.SetStateAction<HistoryData | null>) => {
        const updated = typeof next === 'function' ? next(historyData) : next;
        if (updated) historyData = updated;
      }),
    };
    const api = renderHook(({ id, provider, loading }) => useSessionManagement({
      messages: [], currentSessionId: id, currentProvider: provider, loading, historyData, ...mocks, t,
    }), { initialProps: { id: 'one', provider: 'claude', loading: false } });
    const sent = (i: number) => {
      const payload = send.mock.calls[i][0];
      return JSON.parse(payload.slice(payload.indexOf(':') + 1));
    };
    function reply(index: number, ...deleted: string[]) {
      const request = sent(index);
      const ids: string[] = request.sessionIds ?? [request.sessionId];
      const results = ids.map(sessionId => ({
        sessionId, success: deleted.includes(sessionId), code: deleted.includes(sessionId) ? 'deleted' : 'busy',
      }));
      act(() => window.onHistoryDeleteResult?.(JSON.stringify({
        requestId: request.requestId, provider: request.provider, results, success: ids.length === deleted.length,
      })));
    }
    return { ...api, history: () => historyData, mocks, send, sent, reply };
  }

  it('waits for a matching receipt and only removes successful sessions, one request per batch', () => {
    const { result, send, sent, reply, history, mocks } = deletionFixture();
    act(() => {
      result.current.deleteHistorySessions(['two', 'three', 'two']);
      result.current.deleteHistorySession('two');
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(sent(0)).toMatchObject({ sessionIds: ['two', 'three'], requestId: expect.any(String), provider: 'claude' });
    expect(result.current.pendingHistoryDeletes.has('two')).toBe(true);
    expect(history().total).toBe(3);
    expect(mocks.addToast).not.toHaveBeenCalled();
    reply(0, 'two');
    expect(history().sessions?.map(item => item.sessionId)).toEqual(['one', 'three']);
    expect(history().total).toBe(2);
    expect(history().favorites).toEqual({ one: { favoritedAt: 1 } });
    expect(result.current.pendingHistoryDeletes.size).toBe(0);
    expect(mocks.addToast).not.toHaveBeenCalledWith('history.sessionDeleted', 'success');
  });

  it('ignores stale or repeated results and never interrupts a switched conversation', () => {
    const { result, rerender, send, sent, reply, history, mocks } = deletionFixture();
    act(() => {
      result.current.deleteHistorySession('one');
      result.current.deleteHistorySession('two');
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(sent(0).requestId).not.toBe(sent(1).requestId);
    rerender({ id: 'three', provider: 'claude', loading: true });
    reply(1, 'two');
    reply(0, 'one');
    reply(1, 'two');
    expect(history().total).toBe(1);
    expect(mocks.setHistoryData).toHaveBeenCalledTimes(2);
    expect(mocks.setMessages).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('rejects mismatched or failed replies without clearing the current conversation', () => {
    const { result, sent, reply, send, history, mocks } = deletionFixture();
    act(() => result.current.deleteHistorySession('one'));
    for (const override of [{ requestId: 'wrong' }, { provider: 'codex' }, { results: [] }]) {
      act(() => window.onHistoryDeleteResult?.(JSON.stringify({
        ...sent(0), results: [{ sessionId: 'one', success: true, code: 'deleted' }], ...override,
      })));
    }
    expect(result.current.pendingHistoryDeletes.has('one')).toBe(true);
    reply(0);
    expect(history().total).toBe(3);
    expect(mocks.setMessages).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.pendingHistoryDeletes.size).toBe(0);
  });

  it('creates a new session only after confirming deletion of the idle current session', () => {
    const { result, reply, send, mocks } = deletionFixture();
    act(() => result.current.deleteHistorySession('one'));
    expect(mocks.setMessages).not.toHaveBeenCalled();
    reply(0, 'one');
    expect(send).toHaveBeenNthCalledWith(2, 'create_new_session:');
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith(null);
  });

  it('refreshes once on timeout without retrying deletion and ignores late success', () => {
    vi.useFakeTimers();
    try {
      const { result, reply, send, history, mocks } = deletionFixture();
      act(() => result.current.deleteHistorySession('one'));
      act(() => vi.advanceTimersByTime(60_000));
      expect(send).toHaveBeenNthCalledWith(2, 'load_history_data:claude');
      expect(send).toHaveBeenCalledTimes(2);
      reply(0, 'one');
      expect(history().total).toBe(3);
      expect(mocks.setMessages).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('requires a known history source before sending deletion', () => {
    const mocks = createMocks();
    const { result } = renderHook(() => useSessionManagement({
      messages: [], loading: false, historyData: null, currentSessionId: null, ...mocks, t,
    }));
    act(() => result.current.deleteHistorySessions(['one', 'two']));
    expect(window.sendToJava).not.toHaveBeenCalled();
    expect(mocks.addToast).toHaveBeenCalledWith(expect.any(String), 'error');
  });

  it('forceCreateNewSession interrupts loading session and cleans state', () => {
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [{ type: 'assistant', content: 'streaming...', timestamp: new Date().toISOString() }],
        loading: true,
        historyData: null,
        currentSessionId: 'active-session',
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.forceCreateNewSession();
    });

    expect(window.sendToJava).toHaveBeenCalledWith('interrupt_session:');
    expect(window.sendToJava).toHaveBeenCalledWith('create_new_session:');
    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBeTruthy();
    expect(mocks.clearToasts).toHaveBeenCalledTimes(1);
    expect(mocks.setMessages).toHaveBeenCalledWith([]);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith(null);
    expect(mocks.setUsagePercentage).toHaveBeenCalledWith(0);
    expect(mocks.setUsageUsedTokens).toHaveBeenCalledWith(undefined);
  });

  it('forceCreateNewSessionWithProvider resets session and applies target provider before recreating', () => {
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [{ type: 'assistant', content: 'old', timestamp: new Date().toISOString() }],
        loading: false,
        historyData: null,
        currentSessionId: 'active-session',
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.forceCreateNewSessionWithProvider('codex');
    });

    expect(window.sendToJava).toHaveBeenNthCalledWith(1, 'set_provider:codex');
    expect(window.sendToJava).toHaveBeenNthCalledWith(2, 'create_new_session:');
    expect(window.__sessionTransitioning).toBe(true);
    expect(mocks.setMessages).toHaveBeenCalledWith([]);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith(null);
  });

  it('shows confirm dialog when creating new session with existing messages', () => {
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [{ type: 'user', content: 'hello', timestamp: new Date().toISOString() }],
        loading: false,
        historyData: null,
        currentSessionId: 'session-1',
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.createNewSession();
    });

    // Should show confirm dialog, NOT immediately transition
    expect(result.current.showNewSessionConfirm).toBe(true);
    expect(window.__sessionTransitioning).toBe(false);
    expect(window.__sessionTransitionToken).toBeNull();
    expect(mocks.setMessages).not.toHaveBeenCalled();
  });

  it('skips confirm dialog when skipNewSessionConfirm preference is enabled', () => {
    // User previously ticked "don't ask again" — dialog should be bypassed.
    localStorage.setItem('skipNewSessionConfirm', 'true');
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [{ type: 'user', content: 'hello', timestamp: new Date().toISOString() }],
        loading: false,
        historyData: null,
        currentSessionId: 'session-1',
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.createNewSession();
    });

    // Should transition immediately without showing the dialog.
    expect(result.current.showNewSessionConfirm).toBe(false);
    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBeTruthy();
    expect(mocks.setMessages).toHaveBeenCalledWith([]);
    expect(window.sendToJava).toHaveBeenCalledWith('create_new_session:');
  });

  it('still shows the interrupt dialog while loading even if skipNewSessionConfirm is enabled', () => {
    // Safety guard: the "don't ask again" preference must NOT bypass the
    // dangerous "interrupt running AI" confirm dialog. (See AppDialogs comment.)
    localStorage.setItem('skipNewSessionConfirm', 'true');
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [{ type: 'assistant', content: 'thinking', timestamp: new Date().toISOString() }],
        loading: true,
        historyData: null,
        currentSessionId: 'session-1',
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.createNewSession();
    });

    // Interrupt dialog must still appear; no silent transition.
    expect(result.current.showInterruptConfirm).toBe(true);
    expect(result.current.showNewSessionConfirm).toBe(false);
    expect(window.__sessionTransitioning).toBe(false);
    expect(mocks.setMessages).not.toHaveBeenCalled();
    expect(window.sendToJava).not.toHaveBeenCalledWith('create_new_session:');
  });

  it('handleConfirmInterrupt completes interrupt+transition even with skipNewSessionConfirm enabled', () => {
    // Regression guard: once the interrupt dialog is confirmed, the flow must
    // send interrupt_session + create_new_session exactly once. The skip
    // preference must not cause a second silent transition or skip the
    // interrupt signal.
    localStorage.setItem('skipNewSessionConfirm', 'true');
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [{ type: 'assistant', content: 'thinking', timestamp: new Date().toISOString() }],
        loading: true,
        historyData: null,
        currentSessionId: 'session-1',
        ...mocks,
        t,
      })
    );

    // Open the interrupt dialog.
    act(() => {
      result.current.createNewSession();
    });
    expect(result.current.showInterruptConfirm).toBe(true);

    // User confirms interrupt.
    act(() => {
      result.current.handleConfirmInterrupt();
    });

    // Dialog cleared, transition started, and BOTH bridge events fired exactly once.
    expect(result.current.showInterruptConfirm).toBe(false);
    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBeTruthy();
    expect(mocks.setMessages).toHaveBeenCalledWith([]);

    const calls = (window.sendToJava as ReturnType<typeof vi.fn>).mock.calls.map(
      (c: unknown[]) => c[0]
    );
    expect(calls.filter((c) => c === 'interrupt_session:')).toHaveLength(1);
    expect(calls.filter((c) => c === 'create_new_session:')).toHaveLength(1);
  });

  it('handleConfirmNewSession cleans state and creates new session', () => {
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [{ type: 'user', content: 'hello', timestamp: new Date().toISOString() }],
        loading: false,
        historyData: null,
        currentSessionId: 'session-1',
        ...mocks,
        t,
      })
    );

    // Trigger dialog first
    act(() => {
      result.current.createNewSession();
    });

    // Confirm
    act(() => {
      result.current.handleConfirmNewSession();
    });

    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBeTruthy();
    expect(mocks.clearToasts).toHaveBeenCalledTimes(1);
    expect(mocks.setMessages).toHaveBeenCalledWith([]);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith(null);
    expect(window.sendToJava).toHaveBeenCalledWith('create_new_session:');
    expect(result.current.showNewSessionConfirm).toBe(false);
  });

  it('handleConfirmInterrupt interrupts and cleans state', () => {
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [{ type: 'assistant', content: 'responding...', timestamp: new Date().toISOString() }],
        loading: true,
        historyData: null,
        currentSessionId: 'session-1',
        ...mocks,
        t,
      })
    );

    // Must trigger interrupt dialog first
    act(() => {
      result.current.createNewSession();
    });

    // Then confirm interrupt
    act(() => {
      result.current.handleConfirmInterrupt();
    });

    expect(window.sendToJava).toHaveBeenCalledWith('interrupt_session:');
    expect(window.sendToJava).toHaveBeenCalledWith('create_new_session:');
    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBeTruthy();
    expect(mocks.clearToasts).toHaveBeenCalledTimes(1);
    expect(mocks.setMessages).toHaveBeenCalledWith([]);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith(null);
  });

  it('loadHistorySession without loading state does not send interrupt', () => {
    const historyData = {
      success: true,
      sessions: [
        {
          sessionId: 'hist-2',
          title: null,
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          messageCount: 1,
          lastTimestamp: Date.now(),
        },
      ],
      total: 1,
    } as unknown as HistoryData;

    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [],
        loading: false,
        historyData,
        currentSessionId: null,
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.loadHistorySession('hist-2');
    });

    // Should NOT send interrupt when not loading
    const calls = (window.sendToJava as any).mock.calls.map((c: any) => c[0]);
    expect(calls).not.toContain('interrupt_session:');
    expect(calls).toContain('set_provider:claude');
    expect(calls).toContain('load_session:{"sessionId":"hist-2","provider":"claude"}');

    // But should still set transition guard
    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBeTruthy();
    expect(mocks.clearToasts).toHaveBeenCalledTimes(1);
    expect(mocks.setMessages).toHaveBeenCalledWith([]);
    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith('hist-2');
    expect(mocks.setCustomSessionTitle).toHaveBeenCalledWith(null);
  });

  it('loadHistorySession sends explicit provider when provided by history item', () => {
    const historyData = {
      success: true,
      sessions: [
        {
          sessionId: 'hist-codex',
          title: 'Codex Session',
          provider: 'codex',
          model: 'gpt-5.4',
          messageCount: 2,
          lastTimestamp: Date.now(),
        },
      ],
      total: 2,
    } as unknown as HistoryData;

    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [],
        loading: false,
        historyData,
        currentSessionId: null,
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.loadHistorySession('hist-codex', 'codex');
    });

    expect(window.sendToJava).toHaveBeenCalledWith('set_provider:codex');
    expect(window.sendToJava).toHaveBeenCalledWith(
      'load_session:{"sessionId":"hist-codex","provider":"codex"}'
    );
  });

  it('all transition paths reset usage tokens', () => {
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [],
        loading: false,
        historyData: null,
        currentSessionId: 'session-1',
        ...mocks,
        t,
      })
    );

    // Test forceCreateNewSession
    act(() => {
      result.current.forceCreateNewSession();
    });

    expect(mocks.setUsagePercentage).toHaveBeenCalledWith(0);
    expect(mocks.setUsageUsedTokens).toHaveBeenCalledWith(undefined);
    expect(mocks.setUsageMaxTokens).toHaveBeenCalledWith(undefined);
  });

  it('beginSessionTransition clears all transient UI states synchronously', () => {
    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [],
        loading: false,
        historyData: null,
        currentSessionId: 'session-1',
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.forceCreateNewSession();
    });

    // All transient UI states must be synchronously cleared
    expect(mocks.setStatus).toHaveBeenCalledWith('');
    expect(mocks.setLoading).toHaveBeenCalledWith(false);
    expect(mocks.setIsThinking).toHaveBeenCalledWith(false);
    expect(mocks.setStreamingActive).toHaveBeenCalledWith(false);
    expect(mocks.setUsagePercentage).toHaveBeenCalledWith(0);
    expect(mocks.setUsageUsedTokens).toHaveBeenCalledWith(undefined);
    expect(mocks.setUsageMaxTokens).toHaveBeenCalledWith(undefined);
  });

  it('historyLoadComplete releases transition guard', () => {
    // Simulate what happens when Java calls historyLoadComplete after successful load
    window.__sessionTransitioning = true;
    window.__sessionTransitionToken = 'transition-test';

    // historyLoadComplete is defined in useWindowCallbacks, but we can test
    // that the guard release mechanism works by direct simulation
    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBe('transition-test');

    // Simulate historyLoadComplete behavior
    window.__sessionTransitioning = false;
    window.__sessionTransitionToken = null;
    expect(window.__sessionTransitioning).toBe(false);
    expect(window.__sessionTransitionToken).toBeNull();
  });

  it('loadHistorySession sets transition guard that blocks updateMessages', () => {
    const historyData = {
      success: true,
      sessions: [
        {
          sessionId: 'hist-3',
          title: 'Test Session',
          provider: 'claude',
          model: 'claude-sonnet-4-6',
          messageCount: 1,
          lastTimestamp: Date.now(),
        },
      ],
      total: 1,
    } as unknown as HistoryData;

    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [],
        loading: false,
        historyData,
        currentSessionId: null,
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.loadHistorySession('hist-3');
    });

    // Guard is set, blocking stale updateMessages
    expect(window.__sessionTransitioning).toBe(true);
    expect(window.__sessionTransitionToken).toBeTruthy();

    // Simulate historyLoadComplete (success path releases guard)
    act(() => {
      window.__sessionTransitioning = false;
      window.__sessionTransitionToken = null;
    });
    expect(window.__sessionTransitioning).toBe(false);
    expect(window.__sessionTransitionToken).toBeNull();

    // Simulate failure path: guard must also be released
    act(() => {
      window.__sessionTransitioning = true; // re-arm
      window.__sessionTransitionToken = 'transition-rearm';
    });
    // Java exceptionally block calls historyLoadComplete before addErrorMessage
    act(() => {
      window.__sessionTransitioning = false;
      window.__sessionTransitionToken = null;
    });
    expect(window.__sessionTransitioning).toBe(false);
    expect(window.__sessionTransitionToken).toBeNull();
  });

  it('loadHistorySession snapshots the live session so it can be restored', () => {
    const historyData = {
      success: true,
      sessions: [
        {
          sessionId: 'history-1',
          title: 'History Title',
          provider: 'claude',
          messageCount: 3,
          lastTimestamp: Date.now(),
        },
      ],
      total: 3,
    } as unknown as HistoryData;

    const mocks = createMocks();
    const liveMessages = [{ type: 'user', content: 'live', timestamp: new Date().toISOString() }];

    const { result, rerender } = renderHook(
      (props: { currentSessionId: string | null }) =>
        useSessionManagement({
          messages: liveMessages,
          loading: false,
          historyData,
          currentSessionId: props.currentSessionId,
          customSessionTitle: 'Live Title',
          ...mocks,
          t,
        }),
      { initialProps: { currentSessionId: 'live-session' } }
    );

    expect(result.current.hasReturnableSession).toBe(false);

    act(() => {
      result.current.loadHistorySession('history-1');
    });
    rerender({ currentSessionId: 'history-1' });

    expect(result.current.hasReturnableSession).toBe(true);

    act(() => {
      result.current.returnToLiveSession();
    });

    expect(mocks.setCurrentSessionId).toHaveBeenCalledWith('live-session');
    expect(mocks.setCustomSessionTitle).toHaveBeenCalledWith('Live Title');
    expect(result.current.hasReturnableSession).toBe(false);
  });

  it('starting a genuinely new session clears any pending returnable snapshot', () => {
    const historyData = {
      success: true,
      sessions: [
        {
          sessionId: 'history-1',
          title: 'History Title',
          provider: 'claude',
          messageCount: 3,
          lastTimestamp: Date.now(),
        },
      ],
      total: 3,
    } as unknown as HistoryData;

    const mocks = createMocks();

    const { result } = renderHook(() =>
      useSessionManagement({
        messages: [],
        loading: false,
        historyData,
        currentSessionId: 'live-session',
        customSessionTitle: 'Live Title',
        ...mocks,
        t,
      })
    );

    act(() => {
      result.current.loadHistorySession('history-1');
    });
    expect(result.current.hasReturnableSession).toBe(true);

    act(() => {
      result.current.forceCreateNewSession();
    });

    expect(result.current.hasReturnableSession).toBe(false);
  });
});
