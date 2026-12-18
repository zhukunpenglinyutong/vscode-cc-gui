import { useState, useCallback, useEffect } from 'react';
import type { CodexCustomModel, ModelPricing } from '../../../types/provider';
import { isValidModelPricing, STORAGE_KEYS, validateCodexCustomModels } from '../../../types/provider';
import { sendBridgeEvent } from '../../../utils/bridge';

const STORAGE_KEY_TO_PROVIDER: Partial<Record<string, 'claude' | 'codex'>> = {
  [STORAGE_KEYS.CLAUDE_CUSTOM_MODELS]: 'claude',
  [STORAGE_KEYS.CODEX_CUSTOM_MODELS]: 'codex',
};

/**
 * Read plugin-level custom models from localStorage
 */
function stripContextWindowMetadata(value: unknown): unknown {
  if (!Array.isArray(value)) {
    return value;
  }
  return value.map(model => {
    if (!model || typeof model !== 'object' || Array.isArray(model)) {
      return model;
    }
    return Object.fromEntries(
      Object.entries(model).filter(([key]) => key !== 'contextWindowTokens'),
    );
  });
}

function validatePluginModels(storageKey: string, value: unknown): CodexCustomModel[] {
  const candidate = storageKey === STORAGE_KEYS.CLAUDE_CUSTOM_MODELS
    ? stripContextWindowMetadata(value)
    : value;
  return validateCodexCustomModels(candidate);
}

function readPluginModels(storageKey: string) {
  try {
    const stored = localStorage.getItem(storageKey);
    if (stored === null) return { models: [], source: null };
    const parsed: unknown = JSON.parse(stored);
    const models = validatePluginModels(storageKey, parsed);
    // A partially readable list must not be replaced by its valid subset.
    const valid = Array.isArray(parsed) && parsed.length === models.length
      && new Set(models.map(model => model.id)).size === models.length;
    return { models, source: valid ? stored : undefined };
  } catch {
    return { models: [], source: undefined };
  }
}

function readConfiguredClaudePricingModels(): CodexCustomModel[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.CLAUDE_CONFIGURED_MODEL_PRICING);
    if (!stored) {
      return [];
    }
    const parsed = JSON.parse(stored);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [];
    }
    return Object.entries(parsed as Record<string, unknown>).flatMap(([id, pricing]) => {
      if (!id.trim() || !isValidModelPricing(pricing)) return [];
      const normalizedId = normalizeComparableModelId(id.trim());
      if (!normalizedId) return [];
      return [{
        id: normalizedId,
        label: normalizedId,
        pricing: pricing as ModelPricing,
      }];
    });
  } catch {
    return [];
  }
}

function normalizeComparableModelId(modelId: string): string {
  return modelId.trim().replace(/\[1m\]$/i, '');
}

/**
 * Mirror custom model metadata into the Java config file used by usage displays and aggregators.
 * The complete model list is sent because deleting a model or clearing optional metadata
 * must replace the provider's persisted maps, not merge with stale entries.
 */
function syncCustomModelMetadata(storageKey: string, models: CodexCustomModel[]) {
  const provider = STORAGE_KEY_TO_PROVIDER[storageKey];
  if (!provider) {
    return;
  }

  const syncModels = provider === 'claude'
    ? [
      ...models,
      ...readConfiguredClaudePricingModels(),
    ]
    : models;

  sendBridgeEvent('set_custom_model_pricing', JSON.stringify({
    provider,
    models: syncModels,
  }));
}

/** Custom event detail shape for localStorageChange */
interface LocalStorageChangeDetail {
  key: string;
}

/**
 * Hook to manage plugin-level custom models with localStorage persistence.
 * Listens for both native StorageEvent (cross-tab) and custom localStorageChange (same-tab) events.
 */
export function usePluginModels(storageKey: string) {
  const [{ models, source }, setList] = useState(() => readPluginModels(storageKey));
  const reload = useCallback(() => {
    const current = readPluginModels(storageKey);
    setList(current);
    return current.source;
  }, [storageKey]);

  useEffect(() => {
    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === storageKey || e.key === null) reload();
    };
    const handleCustomChange = (e: Event) => {
      const detail = (e as CustomEvent<LocalStorageChangeDetail>).detail;
      if (detail?.key === storageKey) reload();
    };
    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('localStorageChange', handleCustomChange);
    return () => {
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('localStorageChange', handleCustomChange);
    };
  }, [storageKey, reload]);

  const updateModels = useCallback((newModels: CodexCustomModel[]) => {
    const validModels = validatePluginModels(storageKey, newModels);
    const localOnly = !!window.__ccguiPageState;
    try {
      if (localOnly && (source === undefined || validModels.length !== newModels.length
        || localStorage.getItem(storageKey) !== source)) return false;
      localStorage.setItem(storageKey, JSON.stringify(validModels));
    } catch {
      // The caller keeps the edit open if storage is disabled or full.
      return false;
    }
    window.dispatchEvent(new CustomEvent('localStorageChange', { detail: { key: storageKey } }));
    if (!localOnly) syncCustomModelMetadata(storageKey, validModels);
    return true;
  }, [storageKey, source]);

  return { models, source, reload, updateModels };
}
