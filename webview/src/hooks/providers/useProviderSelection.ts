import { useCallback, useMemo } from 'react';
import type { ModelInfo, PermissionMode } from '../../components/ChatInputBox/types';
import { isValidPermissionMode } from '../../components/ChatInputBox/types';
import { sendBridgeEvent } from '../../utils/bridge';
import { isTabRecoveryPending } from '../../utils/sessionTransitionState';
import {
  applyCliModeSelect,
  applyModelSelect,
  resolveProviderModel,
  resolveProviderPermissionMode,
  selectedModelForProvider,
  type CliModeSelectActions,
  type ModelSelectActions,
  type ProviderModelSelection,
} from '../modelProviderStateHelpers';
import type { UseWindowCallbacksOptions } from '../useWindowCallbacks';
import { changeCliOption } from './cliState';
import { isCliOnlyProvider } from './cliProviders';
import type { UseModelStatePersistenceOptions } from './useModelStatePersistence';

type CliSlots = NonNullable<UseWindowCallbacksOptions['cliStateSetters']>;

export function useCliStateSetters({
  setSelectedGrokModel, setGrokPermissionMode, setSelectedKimiModel, setKimiPermissionMode,
  setSelectedMiniMaxModel, setMiniMaxPermissionMode, setSelectedZcodeModel, setZcodePermissionMode,
  setSelectedOpenCodeModel, setOpenCodePermissionMode, setSelectedPiModel, setPiPermissionMode,
  setSelectedOmpModel, setOmpPermissionMode, setSelectedDshModel, setDshPermissionMode,
  setDshPreset, setSelectedGeminiModel, setGeminiPermissionMode,
}: UseModelStatePersistenceOptions) {
  return useMemo<CliSlots>(() => ({
    grok: { setSelectedModel: setSelectedGrokModel, setPermissionMode: setGrokPermissionMode },
    kimi: { setSelectedModel: setSelectedKimiModel, setPermissionMode: setKimiPermissionMode },
    minimax: { setSelectedModel: setSelectedMiniMaxModel, setPermissionMode: setMiniMaxPermissionMode },
    zcode: { setSelectedModel: setSelectedZcodeModel, setPermissionMode: setZcodePermissionMode },
    opencode: { setSelectedModel: setSelectedOpenCodeModel, setPermissionMode: setOpenCodePermissionMode },
    pi: { setSelectedModel: setSelectedPiModel, setPermissionMode: setPiPermissionMode },
    omp: { setSelectedModel: setSelectedOmpModel, setPermissionMode: setOmpPermissionMode },
    dsh: { setSelectedModel: setSelectedDshModel, setPermissionMode: setDshPermissionMode, setDshPreset },
    gemini: { setSelectedModel: setSelectedGeminiModel, setPermissionMode: setGeminiPermissionMode },
  }), [
    setSelectedGrokModel, setGrokPermissionMode, setSelectedKimiModel, setKimiPermissionMode,
    setSelectedMiniMaxModel, setMiniMaxPermissionMode, setSelectedZcodeModel, setZcodePermissionMode,
    setSelectedOpenCodeModel, setOpenCodePermissionMode, setSelectedPiModel, setPiPermissionMode,
    setSelectedOmpModel, setOmpPermissionMode, setSelectedDshModel, setDshPermissionMode,
    setDshPreset, setSelectedGeminiModel, setGeminiPermissionMode,
  ]);
}

interface ModeActions extends CliModeSelectActions {
  currentProvider: string;
  setClaudePermissionMode: (mode: PermissionMode) => void;
}

export function useModeSelect(
  {
    currentProvider,
    setPermissionMode,
    setClaudePermissionMode,
    setGrokPermissionMode,
    setKimiPermissionMode,
    setMiniMaxPermissionMode,
    setZcodePermissionMode,
    setOpenCodePermissionMode,
    setPiPermissionMode,
    setOmpPermissionMode,
    setDshPermissionMode,
    setGeminiPermissionMode,
    setSelectedOmpModel,
  }: ModeActions,
  selectCodexMode: (mode: PermissionMode) => void,
  cliSlots: CliSlots,
  cliOptionFailure: () => void,
) {
  return useCallback((mode: PermissionMode, trackRequest?: (request: Promise<boolean>) => void) => {
    if (isTabRecoveryPending()) return;
    const normalizedMode: PermissionMode = mode === 'sandbox' && currentProvider !== 'gemini'
      ? 'default'
      : mode;
    if (currentProvider === 'codex') {
      if (!window.__ccguiPageState) setPermissionMode(normalizedMode);
      selectCodexMode(normalizedMode);
      return;
    }
    if (window.__ccguiPageState && currentProvider !== 'omp') {
      const setMode = currentProvider === 'claude' ? setClaudePermissionMode : cliSlots[currentProvider]?.setPermissionMode;
      if (!setMode) return cliOptionFailure();
      const request = changeCliOption('set_mode', normalizedMode, () => {
        setPermissionMode(normalizedMode);
        setMode(normalizedMode);
      }, cliOptionFailure);
      trackRequest?.(request);
      return;
    }
    if (isCliOnlyProvider(currentProvider)) {
      applyCliModeSelect(currentProvider, normalizedMode, {
        setPermissionMode,
        setGrokPermissionMode,
        setKimiPermissionMode,
        setMiniMaxPermissionMode,
        setZcodePermissionMode,
        setOpenCodePermissionMode,
        setPiPermissionMode,
        setOmpPermissionMode,
        setDshPermissionMode,
        setGeminiPermissionMode,
        setSelectedOmpModel,
      });
      return;
    }
    setPermissionMode(normalizedMode);
    setClaudePermissionMode(normalizedMode);
    sendBridgeEvent('set_mode', normalizedMode);
  }, [
    currentProvider,
    selectCodexMode,
    cliSlots,
    cliOptionFailure,
    setPermissionMode,
    setClaudePermissionMode,
    setGrokPermissionMode,
    setKimiPermissionMode,
    setMiniMaxPermissionMode,
    setZcodePermissionMode,
    setOpenCodePermissionMode,
    setPiPermissionMode,
    setOmpPermissionMode,
    setSelectedOmpModel,
    setDshPermissionMode,
    setGeminiPermissionMode,
  ]);
}

interface ModelActions extends ModelSelectActions {
  currentProvider: string;
  longContextEnabled: boolean;
  setSelectedGeminiModel: (modelId: string) => void;
}

export function useModelSelect(
  {
    currentProvider,
    longContextEnabled,
    setSelectedGeminiModel,
    setSelectedClaudeModel,
    setSelectedCodexModel,
    setSelectedGrokModel,
    setSelectedKimiModel,
    setSelectedMiniMaxModel,
    setSelectedZcodeModel,
    setSelectedOpenCodeModel,
    setSelectedPiModel,
    setSelectedOmpModel,
    setSelectedDshModel,
    setOmpPermissionMode,
    setPermissionMode,
  }: ModelActions,
  ompRoles: ModelInfo[],
  codexSaveFailed: () => void,
) {
  return useCallback((modelId: string) => {
    if (isTabRecoveryPending()) return;
    if (window.__ccguiPageState && currentProvider === 'codex') {
      void changeCliOption('set_model', modelId, () => setSelectedCodexModel(modelId), codexSaveFailed);
      return;
    }
    if (currentProvider === 'gemini') {
      setSelectedGeminiModel(modelId);
      sendBridgeEvent('set_model', modelId);
      return;
    }
    applyModelSelect(currentProvider, modelId, longContextEnabled, ompRoles, {
      setSelectedClaudeModel,
      setSelectedCodexModel,
      setSelectedGrokModel,
      setSelectedKimiModel,
      setSelectedMiniMaxModel,
      setSelectedZcodeModel,
      setSelectedOpenCodeModel,
      setSelectedPiModel,
      setSelectedOmpModel,
      setSelectedDshModel,
      setOmpPermissionMode,
      setPermissionMode,
    });
  }, [
    currentProvider,
    longContextEnabled,
    ompRoles,
    codexSaveFailed,
    setPermissionMode,
    setSelectedClaudeModel,
    setSelectedCodexModel,
    setSelectedGrokModel,
    setSelectedKimiModel,
    setSelectedMiniMaxModel,
    setSelectedZcodeModel,
    setSelectedOpenCodeModel,
    setSelectedPiModel,
    setSelectedOmpModel,
    setOmpPermissionMode,
    setSelectedDshModel,
    setSelectedGeminiModel,
  ]);
}

// The active label and the provider switch must resolve from the same model slots.
function useSelectedModels({
  selectedCodexModel,
  selectedClaudeModel,
  selectedGrokModel,
  selectedKimiModel,
  selectedMiniMaxModel,
  selectedZcodeModel,
  selectedOpenCodeModel,
  selectedPiModel,
  selectedOmpModel,
  selectedDshModel,
  selectedGeminiModel,
}: UseModelStatePersistenceOptions): ProviderModelSelection {
  return useMemo(() => ({
    claude: selectedClaudeModel,
    codex: selectedCodexModel,
    grok: selectedGrokModel,
    kimi: selectedKimiModel,
    minimax: selectedMiniMaxModel,
    zcode: selectedZcodeModel,
    opencode: selectedOpenCodeModel,
    pi: selectedPiModel,
    omp: selectedOmpModel,
    dsh: selectedDshModel,
    gemini: selectedGeminiModel,
  }), [
    selectedCodexModel,
    selectedClaudeModel,
    selectedGrokModel,
    selectedKimiModel,
    selectedMiniMaxModel,
    selectedZcodeModel,
    selectedOpenCodeModel,
    selectedPiModel,
    selectedOmpModel,
    selectedDshModel,
    selectedGeminiModel,
  ]);
}

export function useProviderSwitch(
  state: UseModelStatePersistenceOptions,
  invalidateCodexRequest: () => void,
) {
  const {
    currentProvider,
    setCurrentProvider,
    setPermissionMode,
    longContextEnabled,
    claudePermissionMode,
    codexPermissionMode,
    grokPermissionMode,
    kimiPermissionMode,
    miniMaxPermissionMode,
    zcodePermissionMode,
    openCodePermissionMode,
    piPermissionMode,
    ompPermissionMode,
    dshPermissionMode,
    geminiPermissionMode,
    geminiSandbox,
  } = state;
  const models = useSelectedModels(state);
  const selectedModel = selectedModelForProvider(currentProvider, models);
  const handleProviderSelect = useCallback((providerId: string) => {
    if (isTabRecoveryPending()) return;
    // Invalidate first: set_provider may synchronously deliver a late error.
    invalidateCodexRequest();
    setCurrentProvider(providerId);
    // VS Code supplies the new binding's selections. Echoing a placeholder
    // model would overwrite the restored choice.
    if (window.__ccguiPageState && providerId === 'codex') return;
    sendBridgeEvent('set_provider', providerId);

    const modeToSet = resolveProviderPermissionMode(providerId, {
      claude: claudePermissionMode,
      codex: codexPermissionMode,
      grok: grokPermissionMode,
      kimi: kimiPermissionMode,
      minimax: miniMaxPermissionMode,
      zcode: zcodePermissionMode,
      opencode: openCodePermissionMode,
      pi: piPermissionMode,
      omp: ompPermissionMode,
      dsh: dshPermissionMode,
      gemini: geminiPermissionMode,
    });
    setPermissionMode(modeToSet);
    // Dynamic omp roles are not in Java's static mode whitelist — the
    // set_model event below carries the role; skip set_mode for them.
    if (!(window.__ccguiPageState && isCliOnlyProvider(providerId))
      && (providerId !== 'omp' || isValidPermissionMode(modeToSet))) {
      sendBridgeEvent('set_mode', modeToSet);
    }

    const newModel = resolveProviderModel(providerId, models, longContextEnabled);
    sendBridgeEvent('set_model', newModel);
    if (providerId === 'gemini' && !window.__ccguiPageState) {
      sendBridgeEvent('set_gemini_sandbox', String(geminiSandbox));
    }
  }, [
    invalidateCodexRequest,
    setCurrentProvider,
    setPermissionMode,
    claudePermissionMode,
    codexPermissionMode,
    grokPermissionMode,
    kimiPermissionMode,
    miniMaxPermissionMode,
    zcodePermissionMode,
    openCodePermissionMode,
    piPermissionMode,
    ompPermissionMode,
    dshPermissionMode,
    geminiPermissionMode,
    geminiSandbox,
    models,
    longContextEnabled,
  ]);

  return { selectedModel, handleProviderSelect };
}
