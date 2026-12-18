import { useCallback, useState } from 'react';
import { sendBridgeEvent } from '../../utils/bridge';
import { changeCliOption } from './cliState';
import { CODEX_MODELS } from '../../components/ChatInputBox/types';
import type { CodexFastMode, PermissionMode, ReasoningEffort } from '../../components/ChatInputBox/types';

export const DEFAULT_CODEX_EFFORT: ReasoningEffort = 'high';

/**
 * Codex-specific selectable state. `reasoningEffort` lives here because the
 * value set includes Codex-native Ultra delegation. Other providers expose
 * only the efforts they support.
 */
export function useCodexProvider(onWorkspaceSaveFailed?: () => void) {
  const [selectedCodexModel, setSelectedCodexModel] = useState(CODEX_MODELS[0].id);
  const [codexPermissionMode, setCodexPermissionMode] = useState<PermissionMode>('default');
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>(DEFAULT_CODEX_EFFORT);
  const [codexFastMode, setCodexFastMode] = useState<CodexFastMode>('normal');

  const handleReasoningChange = useCallback((effort: ReasoningEffort) => {
    if (onWorkspaceSaveFailed) {
      void changeCliOption('set_reasoning_effort', effort, () => setReasoningEffort(effort), onWorkspaceSaveFailed);
      return;
    }
    setReasoningEffort(effort);
    sendBridgeEvent('set_reasoning_effort', effort);
  }, [onWorkspaceSaveFailed]);

  const handleCodexFastModeChange = useCallback((mode: CodexFastMode) => {
    setCodexFastMode(mode);
    sendBridgeEvent('set_codex_fast_mode', mode);
  }, []);

  return {
    selectedCodexModel,
    setSelectedCodexModel,
    codexPermissionMode,
    setCodexPermissionMode,
    reasoningEffort,
    setReasoningEffort,
    codexFastMode,
    setCodexFastMode,
    handleReasoningChange,
    handleCodexFastModeChange,
  };
}

export type UseCodexProviderReturn = ReturnType<typeof useCodexProvider>;
