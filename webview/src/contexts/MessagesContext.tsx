import { createContext, useContext, useMemo, useState, useEffect, useRef, type ReactNode } from 'react';
import { readPageState, readTranscript, savePageState } from './pageState';
import type { ClaudeMessage, SubagentHistoryResponse } from '../types';

export const DEFAULT_STATUS = 'ready';

export interface MessagesContextValue {
  messages: ClaudeMessage[];
  setMessages: React.Dispatch<React.SetStateAction<ClaudeMessage[]>>;
  subagentHistories: Record<string, SubagentHistoryResponse>;
  setSubagentHistories: React.Dispatch<React.SetStateAction<Record<string, SubagentHistoryResponse>>>;
  status: string;
  setStatus: React.Dispatch<React.SetStateAction<string>>;
  loading: boolean;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  loadingStartTime: number | null;
  setLoadingStartTime: React.Dispatch<React.SetStateAction<number | null>>;
  isThinking: boolean;
  setIsThinking: React.Dispatch<React.SetStateAction<boolean>>;
  streamingActive: boolean;
  setStreamingActive: React.Dispatch<React.SetStateAction<boolean>>;
}

const MessagesContext = createContext<MessagesContextValue | null>(null);

/**
 * Provides messages flow state (messages, subagent histories, loading, streaming).
 * Stage 1 of TASK-P1-01 (App.tsx God Component decomposition).
 *
 * Currently only App.tsx consumes this context. As subsequent stages migrate
 * downstream hooks (useWindowCallbacks, useMessageSender, useSessionManagement)
 * to read setters via useMessages() directly, prop drilling will collapse.
 */
export function MessagesProvider({ children }: { children: ReactNode }) {
  const [messages, setMessages] = useState(readTranscript);
  const [subagentHistories, setSubagentHistories] = useState<Record<string, SubagentHistoryResponse>>({});
  const [status, setStatus] = useState<string>(DEFAULT_STATUS);
  const [loading, setLoading] = useState(() => readPageState().loading === true);
  // The host replays the in-progress answer. Save accepted prompts and settled
  // replies, avoiding a full transcript serialization for every text delta.
  const savedPrompt = useRef<ClaudeMessage | null | undefined>(undefined);
  useEffect(() => {
    if (!loading) {
      savedPrompt.current = undefined;
      savePageState({ messages, loading });
      return;
    }
    const prompt = messages.at(-1)?.isStreaming ? messages.at(-2) : messages.at(-1);
    // Structural records and errors may land before stream_end. Those are
    // replayed by the host, so only a newly accepted prompt advances the cache.
    if (savedPrompt.current !== undefined && (!prompt?.isOptimistic || savedPrompt.current === prompt)) return;
    savedPrompt.current = prompt ?? null;
    savePageState({ messages: messages.at(-1)?.isStreaming ? messages.slice(0, -1) : messages, loading });
  }, [messages, loading]);
  const [loadingStartTime, setLoadingStartTime] = useState<number | null>(null);
  const [isThinking, setIsThinking] = useState<boolean>(false);
  const [streamingActive, setStreamingActive] = useState<boolean>(false);

  const value = useMemo<MessagesContextValue>(
    () => ({
      messages,
      setMessages,
      subagentHistories,
      setSubagentHistories,
      status,
      setStatus,
      loading,
      setLoading,
      loadingStartTime,
      setLoadingStartTime,
      isThinking,
      setIsThinking,
      streamingActive,
      setStreamingActive,
    }),
    [messages, subagentHistories, status, loading, loadingStartTime, isThinking, streamingActive],
  );

  return <MessagesContext.Provider value={value}>{children}</MessagesContext.Provider>;
}

/**
 * Read messages flow state. Must be used within MessagesProvider.
 *
 * Note: this hook returns the full context value. Components that re-render
 * frequently and only need a subset (e.g. only `messages`) should consider
 * splitting into focused selector hooks if profiling shows pressure.
 */
export function useMessages(): MessagesContextValue {
  const ctx = useContext(MessagesContext);
  if (ctx === null) {
    throw new Error('useMessages must be used within a MessagesProvider');
  }
  return ctx;
}

export { MessagesContext };
