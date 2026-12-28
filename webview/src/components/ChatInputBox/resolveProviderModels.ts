import type { ModelInfo } from './types';
import {
  CLAUDE_MODELS,
  CODEX_MODELS,
  DEFAULT_CLAUDE_MODEL_ID,
  GROK_MODELS,
  OMP_MODELS,
  strip1MContextSuffix,
} from './types';
import { buildCodexModelList } from './codexModelList';
import {
  applyClaudeModelMapping,
  readClaudeModelMapping,
  type ClaudeModelMapping,
} from '../../utils/claudeModelMapping';
import { normalizeSessionClaudeModelId, readCustomClaudeModels } from '../../utils/customClaudeModels';
import { getSessionClaudeModelCatalog } from '../../utils/sessionClaudeModelCatalog';

export interface ResolveProviderModelsInput {
  provider: string;
  /** Dynamic catalog from useCliModels (may be static fallback when empty). */
  cliModels: ModelInfo[];
  /**
   * True only when the backend returned real catalog entries.
   * When false, cliModels is the static fallback and must not replace built-ins
   * for Codex (see buildCodexModelList).
   */
  cliCatalogHasEntries?: boolean;
  claudeCustomModels?: ModelInfo[];
  codexCustomModels?: ModelInfo[];
  claudeMapping?: ClaudeModelMapping | null;
  claudeReplaceBuiltInOptions?: boolean;
}

/** Queued turns can resume before the toolbar commits a supplier's new selection. */
export function resolveSessionClaudeModel(selectedModel: string, pickerModels?: readonly ModelInfo[]): string {
  const catalog = getSessionClaudeModelCatalog();
  if (!catalog) return selectedModel;
  const custom = readCustomClaudeModels();
  const models = pickerModels ?? resolveProviderModels({
    provider: 'claude',
    cliModels: catalog.models,
    cliCatalogHasEntries: catalog.models.length > 0,
    claudeReplaceBuiltInOptions: catalog.replaceBuiltInOptions,
    claudeMapping: readClaudeModelMapping(),
    claudeCustomModels: custom,
  });
  const id = strip1MContextSuffix(selectedModel);
  const migrated = normalizeSessionClaudeModelId(id, catalog, new Set(custom.map(model => model.id)));
  if (models.some(model => model.id === migrated)) return migrated;

  // A supplier that owns the whole picker can replace a vanished route.
  if (catalog.replaceBuiltInOptions && models.length) return catalog.defaultModel ?? models[0].id;
  if (id.startsWith('ccs-claude-')) return catalog.defaultModel ?? DEFAULT_CLAUDE_MODEL_ID;

  // Drop a previous supplier's non-Claude id when returning to built-ins.
  const name = id.trim().toLowerCase();
  const looksClaude = name.startsWith('claude-') || /^(opus|sonnet|haiku|fable|default|best|opusplan)$/.test(name);
  if (name && !looksClaude && models.length && !models.some(model => strip1MContextSuffix(model.id) === id)) {
    return catalog.defaultModel ?? DEFAULT_CLAUDE_MODEL_ID;
  }
  return id;
}

/**
 * Single source of truth for the model picker list — used by:
 *  - main chat toolbar (ButtonArea)
 *  - Prompt Enhancer settings
 *  - Commit AI settings
 *
 * Keep all three UIs in lockstep so users never see divergent catalogs.
 */
export function resolveProviderModels({
  provider,
  cliModels,
  cliCatalogHasEntries = false,
  claudeCustomModels = [],
  codexCustomModels = [],
  claudeMapping = null,
  claudeReplaceBuiltInOptions = false,
}: ResolveProviderModelsInput): ModelInfo[] {
  if (provider === 'codex') {
    const catalogModels = cliCatalogHasEntries ? cliModels : [];
    return buildCodexModelList(catalogModels, codexCustomModels, CODEX_MODELS);
  }

  if (provider === 'grok') {
    // Prefer dynamic catalog (config profiles from get_cli_models). When the
    // catalog is empty/unavailable, fall back to the static profile slot.
    if (cliCatalogHasEntries && cliModels.length > 0) {
      return cliModels;
    }
    return cliModels.length > 0 ? cliModels : GROK_MODELS;
  }

  if (provider === 'kimi' || provider === 'minimax' || provider === 'zcode' || provider === 'opencode' || provider === 'pi' || provider === 'dsh' || provider === 'gemini') {
    // Runtime catalog from the CLI/host (static fallback list when offline).
    return cliModels;
  }

  if (provider === 'omp') {
    // 'auto' first, then the dynamic catalog. Model roles (smol/slow/plan/…)
    // are NOT listed here — they live in the mode selector (ModeSelect),
    // which sets the model to the role id as a shortcut.
    // Dedupe by id — the static-fallback cliModels IS OMP_MODELS, so 'auto'
    // would otherwise appear twice.
    const merged = [...OMP_MODELS, ...cliModels];
    const seenIds = new Set<string>();
    return merged.filter((m) => {
      if (seenIds.has(m.id)) return false;
      seenIds.add(m.id);
      return true;
    });
  }

  // Claude (default)
  if (claudeReplaceBuiltInOptions) {
    // cc-switch publishes explicit routes, labels and descriptions. Replacing
    // these with family slots would send every choice to the default provider.
    return cliModels;
  }
  let builtIns: ModelInfo[] = CLAUDE_MODELS;
  if (claudeMapping && Object.keys(claudeMapping).length > 0) {
    try {
      builtIns = CLAUDE_MODELS.map((m) => applyClaudeModelMapping(m, claudeMapping));
    } catch {
      builtIns = CLAUDE_MODELS;
    }
  }

  if (claudeCustomModels.length === 0 && !cliCatalogHasEntries) {
    return builtIns;
  }

  // Picker options and customs first; collapse duplicate *labels* (built-in slots mapped
  // to the same real model name) the same way the settings panel used to.
  const merged = [...(cliCatalogHasEntries ? cliModels : []), ...claudeCustomModels, ...builtIns];
  const seenLabels = new Set<string>();
  const seenIds = new Set<string>();
  return merged.filter((m) => {
    if (seenIds.has(m.id)) return false;
    seenIds.add(m.id);
    const key = m.label.trim().toLowerCase();
    if (key && seenLabels.has(key)) return false;
    if (key) seenLabels.add(key);
    return true;
  });
}
