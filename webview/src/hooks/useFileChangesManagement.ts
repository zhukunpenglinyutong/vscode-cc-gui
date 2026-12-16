import { useCallback, useEffect, useState, type RefObject } from 'react';
import type { FileChangeSummary } from '../types';
import { clearLedgerMeta } from '../utils/sessionFileLedger';
import { useFileChanges } from './useFileChanges';

export interface UseFileChangesManagementOptions extends Pick<Parameters<typeof useFileChanges>[0],
  'messages' | 'getContentBlocks' | 'findToolResult' | 'subagentHistories'> {
  currentSessionId: string | null;
  currentSessionIdRef: RefObject<string | null>;
}

export type FileChange = Pick<FileChangeSummary, 'filePath' | 'operations'>;
type ProcessedTools = Map<string, Set<string>>;

function readProcessedTools(sessionId: string | null): ProcessedTools {
  const tools: ProcessedTools = new Map();
  if (!sessionId) return tools;
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`processed-files-${sessionId}`) ?? '{}');
    // Legacy path-only lists cannot tell which edits were acknowledged.
    if (!value || typeof value !== 'object' || Array.isArray(value)) return tools;
    for (const [filePath, ids] of Object.entries(value)) {
      if (Array.isArray(ids) && ids.every((id): id is string => typeof id === 'string' && !!id)) {
        tools.set(filePath, new Set(ids));
      }
    }
  } catch {
    console.warn('Failed to restore processed edits.');
  }
  return tools;
}

function readBaseIndex(sessionId: string | null) {
  if (!sessionId) return 0;
  try {
    const index = Number(localStorage.getItem(`keep-all-base-${sessionId}`));
    return Number.isSafeInteger(index) && index >= 0 ? index : 0;
  } catch {
    console.warn('Failed to restore Keep All state.');
    return 0;
  }
}

function persistProcessedTools(sessionId: string, tools: ProcessedTools) {
  const key = `processed-files-${sessionId}`;
  try {
    if (tools.size) {
      const entries = Array.from(tools, ([path, ids]) => [path, [...ids]]);
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)));
    } else {
      localStorage.removeItem(key);
    }
  } catch {
    console.warn('Failed to persist processed edits.');
  }
}

function pruneSessionStorage() {
  const maxKeys = 50;
  try {
    const keys = Object.keys(localStorage)
      .filter(key => key.startsWith('processed-files-') || key.startsWith('keep-all-base-'));
    for (const key of keys.slice(0, -maxKeys)) localStorage.removeItem(key);
  } catch {
    // Storage cleanup is optional. Current edits remain available in memory.
  }
}

function readSession(sessionId: string | null) {
  return { sessionId, tools: readProcessedTools(sessionId), base: readBaseIndex(sessionId), changed: false };
}

function readLegacyPath(json: string, interactive: boolean) {
  try {
    const value: unknown = JSON.parse(json);
    if (!value || typeof value !== 'object' || !('filePath' in value) || typeof value.filePath !== 'string') return;
    if ('error' in value && value.error) return;
    if (interactive && (!('action' in value) || (value.action !== 'APPLY' && value.action !== 'REJECT'))) return;
    return value.filePath;
  } catch {
    // An unrecognized callback cannot dismiss an edit.
    return;
  }
}

/** Acknowledge specific tool calls so later edits of the same path remain visible. */
export function useFileChangesManagement({
  currentSessionId,
  currentSessionIdRef,
  messages,
  ...options
}: UseFileChangesManagementOptions) {
  const [session, setSession] = useState(() => readSession(currentSessionId));

  useEffect(pruneSessionStorage, [currentSessionId]);

  useEffect(() => {
    if (session.sessionId !== currentSessionId) {
      setSession(readSession(currentSessionId));
    } else if (currentSessionId && session.changed) {
      persistProcessedTools(currentSessionId, session.tools);
    }
  }, [session, currentSessionId]);

  const filteredFileChanges = useFileChanges({
    ...options, messages, currentSessionId, startFromIndex: session.base, processedTools: session.tools,
  });

  const handleDiscardAll = useCallback((confirmed: FileChange[]) => {
    if (currentSessionId !== currentSessionIdRef.current) return;
    setSession(prev => {
      if (currentSessionId !== prev.sessionId) return prev;
      const tools = new Map(prev.tools);
      for (const { filePath, operations } of confirmed) {
        const ids = new Set(tools.get(filePath));
        for (const op of operations) {
          if (op.toolUseId) ids.add(op.toolUseId);
        }
        if (ids.size) tools.set(filePath, ids);
      }
      return { ...prev, tools, changed: true };
    });
  }, [currentSessionId, currentSessionIdRef]);

  const handleUndoFile = useCallback((filePath: string) => {
    const file = filteredFileChanges.find(item => item.filePath === filePath);
    if (file) handleDiscardAll([file]);
  }, [filteredFileChanges, handleDiscardAll]);

  const handleKeepAll = useCallback(() => {
    const base = messages.length;
    setSession({ sessionId: currentSessionId, tools: new Map(), base, changed: true });
    if (!currentSessionId) return;
    try {
      localStorage.setItem(`keep-all-base-${currentSessionId}`, String(base));
      clearLedgerMeta(currentSessionId);
    } catch {
      console.warn('Failed to persist Keep All state.');
    }
  }, [messages.length, currentSessionId]);

  useEffect(() => {
    const remove = (json: string, interactive: boolean) => {
      const path = readLegacyPath(json, interactive);
      if (path) handleUndoFile(path);
    };
    window.handleRemoveFileFromEdits = raw => remove(raw, false);
    window.handleDiffResult = raw => remove(raw, true);
    return () => {
      delete window.handleRemoveFileFromEdits;
      delete window.handleDiffResult;
    };
  }, [handleUndoFile]);

  return { filteredFileChanges, handleUndoFile, handleDiscardAll, handleKeepAll };
}
