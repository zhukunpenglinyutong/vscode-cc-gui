import { isRecord, readPageState, savePageState } from '../../contexts/pageState';
import { useEffect, useState } from 'react';
import { templateSelection } from './templateSelection';
import { sendBridgeEvent } from '../../utils/bridge';
import {
  CLAUDE_MODELS,
  CODEX_MODELS,
  GROK_DEFAULT_MODEL_ID,
  KIMI_DEFAULT_MODEL_ID,
  MINIMAX_DEFAULT_MODEL_ID,
  OPENCODE_DEFAULT_MODEL_ID,
  PI_DEFAULT_MODEL_ID,
  OMP_DEFAULT_MODEL_ID,
  DSH_DEFAULT_MODEL_ID,
  ZCODE_DEFAULT_MODEL_ID,
  DSH_PRESET_NONE,
  isValidDshPreset,
  isValidPermissionMode,
  normalizeClaudeModelId,
  apply1MContextSuffix,
  strip1MContextSuffix,
} from '../../components/ChatInputBox/types';
import type { CodexFastMode, PermissionMode, ReasoningEffort } from '../../components/ChatInputBox/types';
import { isCliOnlyProvider, normalizeCliPermissionMode, OMP_ROLE_MODEL_IDS } from './cliProviders';

const STORAGE_KEY = 'model-selection-state';
const REASONING_VALUES = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const CODEX_FAST_MODE_VALUES = ['normal', 'fast'] as const;

/**
 * OMP modes are dynamic model roles (designer, vision, …) beyond the static
 * VALID_PERMISSION_MODE_IDS whitelist, so restore accepts any well-formed
 * role id rather than only the static set.
 */
const OMP_MODE_ID_PATTERN = /^[a-zA-Z][\w-]{0,31}$/;
const isRestorableOmpMode = (value: unknown): value is PermissionMode =>
  typeof value === 'string' && OMP_MODE_ID_PATTERN.test(value);

// Older sessions stored autoEdit, but the canonical UI/backend value is acceptEdits.
const normalizeRestoredPermissionMode = (value: unknown): PermissionMode | null => {
  const candidate = value === 'autoEdit' ? 'acceptEdits' : value;
  return typeof candidate === 'string' && isValidPermissionMode(candidate) ? candidate : null;
};

const getCustomModels = (key: string): { id: string }[] => {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

const isReasoningEffort = (value: unknown): value is ReasoningEffort =>
  typeof value === 'string' && (REASONING_VALUES as readonly string[]).includes(value);

const isCodexFastMode = (value: unknown): value is CodexFastMode =>
  typeof value === 'string' && (CODEX_FAST_MODE_VALUES as readonly string[]).includes(value);

export interface UseModelStatePersistenceOptions {
  setCurrentProvider: (value: string) => void;
  setSelectedClaudeModel: (value: string) => void;
  setSelectedCodexModel: (value: string) => void;
  setClaudePermissionMode: (value: PermissionMode) => void;
  setCodexPermissionMode: (value: PermissionMode) => void;
  setSelectedGrokModel: (value: string) => void;
  setSelectedKimiModel: (value: string) => void;
  setSelectedMiniMaxModel: (value: string) => void;
  setSelectedOpenCodeModel: (value: string) => void;
  setSelectedPiModel: (value: string) => void;
  setSelectedOmpModel: (value: string) => void;
  setSelectedDshModel: (value: string) => void;
  setSelectedZcodeModel: (value: string) => void;
  setGrokPermissionMode: (value: PermissionMode) => void;
  setKimiPermissionMode: (value: PermissionMode) => void;
  setMiniMaxPermissionMode: (value: PermissionMode) => void;
  setOpenCodePermissionMode: (value: PermissionMode) => void;
  setPiPermissionMode: (value: PermissionMode) => void;
  setOmpPermissionMode: (value: PermissionMode) => void;
  setDshPermissionMode: (value: PermissionMode) => void;
  setZcodePermissionMode: (value: PermissionMode) => void;
  setPermissionMode: (value: PermissionMode) => void;
  setLongContextEnabled: (value: boolean) => void;
  setReasoningEffort: (value: ReasoningEffort) => void;
  setCodexFastMode: (value: CodexFastMode) => void;
  setDshPreset: (value: string) => void;
  currentProvider: string;
  selectedClaudeModel: string;
  selectedCodexModel: string;
  claudePermissionMode: PermissionMode;
  codexPermissionMode: PermissionMode;
  selectedGrokModel: string;
  selectedKimiModel: string;
  selectedMiniMaxModel: string;
  selectedOpenCodeModel: string;
  selectedPiModel: string;
  selectedOmpModel: string;
  selectedDshModel: string;
  selectedZcodeModel: string;
  grokPermissionMode: PermissionMode;
  kimiPermissionMode: PermissionMode;
  miniMaxPermissionMode: PermissionMode;
  openCodePermissionMode: PermissionMode;
  piPermissionMode: PermissionMode;
  ompPermissionMode: PermissionMode;
  dshPermissionMode: PermissionMode;
  zcodePermissionMode: PermissionMode;
  longContextEnabled: boolean;
  reasoningEffort: ReasoningEffort;
  codexFastMode: CodexFastMode;
  dshPreset: string;
}

/**
 * Persist provider/model/permission state across reloads (including CLI providers).
 */
export function useModelStatePersistence(options: UseModelStatePersistenceOptions) {
  const {
    setCurrentProvider,
    setSelectedClaudeModel,
    setSelectedCodexModel,
    setClaudePermissionMode,
    setCodexPermissionMode,
    setSelectedGrokModel,
    setSelectedKimiModel,
    setSelectedMiniMaxModel,
    setSelectedOpenCodeModel,
    setSelectedPiModel,
    setSelectedOmpModel,
    setSelectedDshModel,
    setSelectedZcodeModel,
    setGrokPermissionMode,
    setKimiPermissionMode,
    setMiniMaxPermissionMode,
    setOpenCodePermissionMode,
    setPiPermissionMode,
    setOmpPermissionMode,
    setDshPermissionMode,
    setZcodePermissionMode,
    setPermissionMode,
    setLongContextEnabled,
    setReasoningEffort,
    setCodexFastMode,
    setDshPreset,
    currentProvider,
    selectedClaudeModel,
    selectedCodexModel,
    claudePermissionMode,
    codexPermissionMode,
    selectedGrokModel,
    selectedKimiModel,
    selectedMiniMaxModel,
    selectedOpenCodeModel,
    selectedPiModel,
    selectedOmpModel,
    selectedDshModel,
    selectedZcodeModel,
    grokPermissionMode,
    kimiPermissionMode,
    miniMaxPermissionMode,
    openCodePermissionMode,
    piPermissionMode,
    ompPermissionMode,
    dshPermissionMode,
    zcodePermissionMode,
    longContextEnabled,
    reasoningEffort,
    codexFastMode,
    dshPreset,
  } = options;

  // The first save effect may run before React repeats setup in Strict Mode.
  const [cached] = useState(() => readPageState().model);
  useEffect(() => {
    try {
      const legacy = isRecord(cached) ? null : localStorage.getItem(STORAGE_KEY);
      const saved: unknown = legacy ? JSON.parse(legacy) : cached;
      let restoredProvider = 'claude';
      let restoredClaudeModel = CLAUDE_MODELS[0].id;
      let restoredCodexModel = CODEX_MODELS[0].id;
      let restoredClaudePermissionMode: PermissionMode = 'bypassPermissions';
      let restoredCodexPermissionMode: PermissionMode = 'default';
      let restoredGrokModel = GROK_DEFAULT_MODEL_ID;
      let restoredKimiModel = KIMI_DEFAULT_MODEL_ID;
      let restoredMiniMaxModel = MINIMAX_DEFAULT_MODEL_ID;
      let restoredOpenCodeModel = OPENCODE_DEFAULT_MODEL_ID;
      let restoredPiModel = PI_DEFAULT_MODEL_ID;
      let restoredOmpModel = OMP_DEFAULT_MODEL_ID;
      let restoredDshModel = DSH_DEFAULT_MODEL_ID;
      let restoredZcodeModel = ZCODE_DEFAULT_MODEL_ID;
      let restoredGrokPermissionMode: PermissionMode = 'default';
      let restoredKimiPermissionMode: PermissionMode = 'default';
      let restoredMiniMaxPermissionMode: PermissionMode = 'default';
      let restoredOpenCodePermissionMode: PermissionMode = 'default';
      let restoredPiPermissionMode: PermissionMode = 'default';
      let restoredOmpPermissionMode: PermissionMode = 'default';
      let restoredDshPermissionMode: PermissionMode = 'default';
      let restoredZcodePermissionMode: PermissionMode = 'default';
      let restoredLongContextEnabled = true;
      let restoredCodexFastMode: CodexFastMode = 'normal';
      let restoredDshPreset = DSH_PRESET_NONE;

      const template = isRecord(cached) ? null : window.__CCGUI_SESSION_TEMPLATE__;
      if (saved || template) {
        const state = templateSelection(isRecord(saved) ? saved : {}, template);

        if (
          state.provider === 'claude'
          || state.provider === 'codex'
          || (typeof state.provider === 'string' && isCliOnlyProvider(state.provider))
        ) {
          restoredProvider = state.provider;
          setCurrentProvider(state.provider);
        }

        const restoredClaudeMode = normalizeRestoredPermissionMode(state.claudePermissionMode);
        if (restoredClaudeMode) {
          restoredClaudePermissionMode = restoredClaudeMode;
        }
        const restoredCodexMode = normalizeRestoredPermissionMode(state.codexPermissionMode);
        if (restoredCodexMode) {
          restoredCodexPermissionMode = restoredCodexMode === 'plan'
            ? 'default'
            : restoredCodexMode;
        }
        const restoredGrokMode = normalizeRestoredPermissionMode(state.grokPermissionMode);
        if (restoredGrokMode) {
          restoredGrokPermissionMode = normalizeCliPermissionMode(restoredGrokMode, 'grok');
        }
        const restoredKimiMode = normalizeRestoredPermissionMode(state.kimiPermissionMode);
        if (restoredKimiMode) {
          restoredKimiPermissionMode = normalizeCliPermissionMode(restoredKimiMode, 'kimi');
        }
        const restoredMiniMaxMode = normalizeRestoredPermissionMode(state.miniMaxPermissionMode);
        if (restoredMiniMaxMode) {
          restoredMiniMaxPermissionMode = normalizeCliPermissionMode(restoredMiniMaxMode, 'minimax');
        }
        const restoredOpenCodeMode = normalizeRestoredPermissionMode(state.openCodePermissionMode);
        if (restoredOpenCodeMode) {
          restoredOpenCodePermissionMode = normalizeCliPermissionMode(restoredOpenCodeMode, 'opencode');
        }
        const restoredPiMode = normalizeRestoredPermissionMode(state.piPermissionMode);
        if (restoredPiMode) {
          restoredPiPermissionMode = normalizeCliPermissionMode(restoredPiMode, 'pi');
        }
        if (isRestorableOmpMode(state.ompPermissionMode)) {
          const restoredOmpMode = state.ompPermissionMode === 'autoEdit'
            ? 'default'
            : state.ompPermissionMode;
          restoredOmpPermissionMode = normalizeCliPermissionMode(restoredOmpMode, 'omp');
        }
        const restoredDshMode = normalizeRestoredPermissionMode(state.dshPermissionMode);
        if (restoredDshMode) {
          restoredDshPermissionMode = normalizeCliPermissionMode(restoredDshMode, 'dsh');
        }
        const restoredZcodeMode = normalizeRestoredPermissionMode(state.zcodePermissionMode);
        if (restoredZcodeMode) {
          restoredZcodePermissionMode = normalizeCliPermissionMode(restoredZcodeMode, 'zcode');
        }
        if (isValidDshPreset(state.dshPreset)) {
          restoredDshPreset = state.dshPreset;
          setDshPreset(restoredDshPreset);
        }

        if (typeof state.longContextEnabled === 'boolean') {
          restoredLongContextEnabled = state.longContextEnabled;
          setLongContextEnabled(state.longContextEnabled);
        }

        if (isReasoningEffort(state.reasoningEffort)) {
          setReasoningEffort(state.reasoningEffort);
        }
        if (isCodexFastMode(state.codexFastMode)) {
          restoredCodexFastMode = state.codexFastMode;
          setCodexFastMode(restoredCodexFastMode);
        }

        const savedClaudeCustomModels = getCustomModels('claude-custom-models');
        const strippedClaudeModel = strip1MContextSuffix(typeof state.claudeModel === 'string' ? state.claudeModel : '');
        const normalizedClaudeModel = normalizeClaudeModelId(strippedClaudeModel);
        if (
          CLAUDE_MODELS.find(m => m.id === normalizedClaudeModel) ||
          savedClaudeCustomModels.find(m => m.id === normalizedClaudeModel)
        ) {
          restoredClaudeModel = normalizedClaudeModel;
          setSelectedClaudeModel(normalizedClaudeModel);
        }

        const savedCodexCustomModels = getCustomModels('codex-custom-models');
        if (typeof state.codexModel === 'string' && (
          CODEX_MODELS.find(m => m.id === state.codexModel) ||
          savedCodexCustomModels.find(m => m.id === state.codexModel)
        )) {
          restoredCodexModel = state.codexModel;
          setSelectedCodexModel(state.codexModel);
        }

        // CLI catalogs are dynamic — accept any non-empty saved id.
        if (typeof state.grokModel === 'string' && state.grokModel.trim()) {
          restoredGrokModel = state.grokModel;
          setSelectedGrokModel(state.grokModel);
        }
        if (typeof state.kimiModel === 'string' && state.kimiModel.trim()) {
          restoredKimiModel = state.kimiModel;
          setSelectedKimiModel(state.kimiModel);
        }
        if (typeof state.miniMaxModel === 'string' && state.miniMaxModel.trim()) {
          restoredMiniMaxModel = state.miniMaxModel;
          setSelectedMiniMaxModel(state.miniMaxModel);
        }
        if (typeof state.openCodeModel === 'string' && state.openCodeModel.trim()) {
          restoredOpenCodeModel = state.openCodeModel;
          setSelectedOpenCodeModel(state.openCodeModel);
        }
        if (typeof state.piModel === 'string' && state.piModel.trim()) {
          restoredPiModel = state.piModel;
          setSelectedPiModel(state.piModel);
        }
        if (typeof state.ompModel === 'string' && state.ompModel.trim()) {
          restoredOmpModel = state.ompModel;
          setSelectedOmpModel(state.ompModel);
        }
        if (typeof state.dshModel === 'string' && state.dshModel.trim()) {
          restoredDshModel = state.dshModel;
          setSelectedDshModel(state.dshModel);
        }
        if (typeof state.zcodeModel === 'string' && state.zcodeModel.trim()) {
          restoredZcodeModel = state.zcodeModel;
          setSelectedZcodeModel(state.zcodeModel);
        }
      }

      // Reconcile omp mode⇔model pairs saved by builds before the two were
      // unified: a role id on either side wins and is mirrored onto the other,
      // so a stale { model: 'auto', mode: 'smol' } restores as model 'smol'.
      // Static roles only — snapshots from those builds predate dynamic roles.
      if (OMP_ROLE_MODEL_IDS.has(restoredOmpModel)) {
        restoredOmpPermissionMode = restoredOmpModel;
      } else if (
        OMP_ROLE_MODEL_IDS.has(restoredOmpPermissionMode)
        && restoredOmpModel === OMP_DEFAULT_MODEL_ID
      ) {
        restoredOmpModel = restoredOmpPermissionMode;
        setSelectedOmpModel(restoredOmpPermissionMode);
      }

      setClaudePermissionMode(restoredClaudePermissionMode);
      setCodexPermissionMode(restoredCodexPermissionMode);
      setGrokPermissionMode(restoredGrokPermissionMode);
      setKimiPermissionMode(restoredKimiPermissionMode);
      setMiniMaxPermissionMode(restoredMiniMaxPermissionMode);
      setOpenCodePermissionMode(restoredOpenCodePermissionMode);
      setPiPermissionMode(restoredPiPermissionMode);
      setOmpPermissionMode(restoredOmpPermissionMode);
      setDshPermissionMode(restoredDshPermissionMode);
      setZcodePermissionMode(restoredZcodePermissionMode);

      let initialPermissionMode: PermissionMode = restoredClaudePermissionMode;
      if (restoredProvider === 'codex') initialPermissionMode = restoredCodexPermissionMode;
      else if (restoredProvider === 'grok') initialPermissionMode = restoredGrokPermissionMode;
      else if (restoredProvider === 'kimi') initialPermissionMode = restoredKimiPermissionMode;
      else if (restoredProvider === 'minimax') initialPermissionMode = restoredMiniMaxPermissionMode;
      else if (restoredProvider === 'opencode') initialPermissionMode = restoredOpenCodePermissionMode;
      else if (restoredProvider === 'pi') initialPermissionMode = restoredPiPermissionMode;
      else if (restoredProvider === 'omp') initialPermissionMode = restoredOmpPermissionMode;
      else if (restoredProvider === 'dsh') initialPermissionMode = restoredDshPermissionMode;
      else if (restoredProvider === 'zcode') initialPermissionMode = restoredZcodePermissionMode;
      setPermissionMode(initialPermissionMode);

      let timer: ReturnType<typeof setTimeout> | undefined;
      let syncRetryCount = 0;
      const MAX_SYNC_RETRIES = 30;

      const syncToBackend = () => {
        if (window.sendToJava) {
          sendBridgeEvent('set_provider', restoredProvider);
          let modelToSync = apply1MContextSuffix(restoredClaudeModel, restoredLongContextEnabled);
          if (restoredProvider === 'codex') modelToSync = restoredCodexModel;
          else if (restoredProvider === 'grok') modelToSync = restoredGrokModel;
          else if (restoredProvider === 'kimi') modelToSync = restoredKimiModel;
          else if (restoredProvider === 'minimax') modelToSync = restoredMiniMaxModel;
          else if (restoredProvider === 'opencode') modelToSync = restoredOpenCodeModel;
          else if (restoredProvider === 'pi') modelToSync = restoredPiModel;
          else if (restoredProvider === 'omp') modelToSync = restoredOmpModel;
          else if (restoredProvider === 'dsh') modelToSync = restoredDshModel;
          else if (restoredProvider === 'zcode') modelToSync = restoredZcodeModel;
          sendBridgeEvent('set_model', modelToSync);
          sendBridgeEvent('set_mode', initialPermissionMode);
          sendBridgeEvent('set_codex_fast_mode', restoredCodexFastMode);
        } else {
          syncRetryCount++;
          if (syncRetryCount < MAX_SYNC_RETRIES) {
            timer = setTimeout(syncToBackend, 100);
          }
        }
      };
      syncToBackend();
      return () => clearTimeout(timer);
    } catch {
      // Failed to load model selection state — fall back to defaults.
    }
  }, []);

  useEffect(() => {
    try {
      const model = {
        provider: currentProvider,
        claudeModel: selectedClaudeModel,
        codexModel: selectedCodexModel,
        claudePermissionMode,
        codexPermissionMode,
        grokModel: selectedGrokModel,
        kimiModel: selectedKimiModel,
        miniMaxModel: selectedMiniMaxModel,
        openCodeModel: selectedOpenCodeModel,
        piModel: selectedPiModel,
        ompModel: selectedOmpModel,
        dshModel: selectedDshModel,
        zcodeModel: selectedZcodeModel,
        grokPermissionMode,
        kimiPermissionMode,
        miniMaxPermissionMode,
        openCodePermissionMode,
        piPermissionMode,
        ompPermissionMode,
        dshPermissionMode,
        zcodePermissionMode,
        longContextEnabled,
        reasoningEffort,
        codexFastMode,
        dshPreset,
      };
      if (window.__CCGUI_DRAFT_CACHE_KEY__) savePageState({ model });
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(model));
    } catch {
      // Failed to save model selection state — non-fatal.
    }
  }, [
    currentProvider,
    selectedClaudeModel,
    selectedCodexModel,
    claudePermissionMode,
    codexPermissionMode,
    selectedGrokModel,
    selectedKimiModel,
    selectedMiniMaxModel,
    selectedOpenCodeModel,
    selectedPiModel,
    selectedOmpModel,
    selectedDshModel,
    selectedZcodeModel,
    grokPermissionMode,
    kimiPermissionMode,
    miniMaxPermissionMode,
    openCodePermissionMode,
    piPermissionMode,
    ompPermissionMode,
    dshPermissionMode,
    zcodePermissionMode,
    longContextEnabled,
    reasoningEffort,
    codexFastMode,
    dshPreset,
  ]);
}
