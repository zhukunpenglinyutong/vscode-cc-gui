import * as path from 'path';
import * as os from 'os';
import * as vscode from 'vscode';
import { isRecord } from './codemossJsonStore';
import { isRuntimeProvider } from '../../cli/cliTools';
import { getCustomModelPricing } from './customPricingStore';
import prices from '../../../runtime/usage/prices.json';

// History scans and in-flight turns must use the same Claude 5 rates.
// Vendor prefixes, snapshot dates and [1m] leave the priced model ID intact.
function claudeFivePricing(model: string) {
  const id = model.match(/claude-(?:opus|sonnet)-5(?:-fast|[.-]\d{1,2})?(?!\d)/)?.[0];
  if (!id) return;
  const table: Record<string, (number | null)[]> = prices;
  const [input, output, cacheRead, cacheWrite] = table[id] ?? [];
  if (input != null && output != null && cacheRead != null && cacheWrite != null) {
    return { input, output, cacheRead, cacheWrite };
  }
}

const MODEL_PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  'claude-opus-4':        { input: 15,   output: 75,   cacheRead: 1.5,  cacheWrite: 18.75 },
  'claude-sonnet-4':      { input: 3,    output: 15,   cacheRead: 0.3,  cacheWrite: 3.75  },
  'claude-haiku-4':       { input: 0.8,  output: 4,    cacheRead: 0.08, cacheWrite: 1     },
  'claude-opus-4-5':      { input: 15,   output: 75,   cacheRead: 1.5,  cacheWrite: 18.75 },
  'claude-sonnet-4-5':    { input: 3,    output: 15,   cacheRead: 0.3,  cacheWrite: 3.75  },
  'claude-haiku-4-5':     { input: 0.8,  output: 4,    cacheRead: 0.08, cacheWrite: 1     },
  'claude-3-7-sonnet':    { input: 3,    output: 15,   cacheRead: 0.3,  cacheWrite: 3.75  },
  'claude-3-5-sonnet':    { input: 3,    output: 15,   cacheRead: 0.3,  cacheWrite: 3.75  },
  'claude-3-5-haiku':     { input: 0.8,  output: 4,    cacheRead: 0.08, cacheWrite: 1     },
  'claude-3-opus':        { input: 15,   output: 75,   cacheRead: 1.5,  cacheWrite: 18.75 },
  'claude-3-haiku':       { input: 0.25, output: 1.25, cacheRead: 0.03, cacheWrite: 0.3   },
  'claude-fable-5-1':    { input: 10,   output: 50,   cacheRead: 1.0, cacheWrite: 12.5  },
  'claude-fable-5':       { input: 10,   output: 50,   cacheRead: 1.0, cacheWrite: 12.5  },
  'gpt-6-astra':          { input: 10,   output: 50,   cacheRead: 1.0, cacheWrite: 0     },
  'gpt-6':                { input: 10,   output: 50,   cacheRead: 1.0, cacheWrite: 0     },
};

export interface UsageRecordInput {
  turnId: string;
  provider: string;
  workspace: string;
  sessionId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheWrite: number;
  timestamp?: number;
  costOverride?: number;
}

interface Tokens {
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  totalTokens: number;
}

interface Turn {
  turnId: string;
  provider: string;
  workspace: string;
  sessionId: string;
  timestamp: number;
  model: string;
  usage: Tokens;
  cost: number;
}

function counter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function costValue(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export type TurnMeasurement = Pick<UsageRecordInput,
  'inputTokens' | 'outputTokens' | 'cacheRead' | 'cacheWrite' | 'costOverride'>;

// Providers send partial snapshots interleaved with text-only results. Omitted
// fields retain the last measurement for this request, explicit zero replaces it.
export function mergeMeasurement(previous: TurnMeasurement | undefined, usage: unknown, cost?: unknown): TurnMeasurement | undefined {
  if (usage !== undefined && !isRecord(usage)) return;
  if (cost !== undefined && !costValue(cost)) return;
  const { input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens } = usage ?? {};
  if (cost === undefined && input_tokens === undefined && output_tokens === undefined
    && cache_read_input_tokens === undefined && cache_creation_input_tokens === undefined) return;
  const inputTokens = input_tokens === undefined ? previous?.inputTokens ?? 0 : input_tokens;
  const outputTokens = output_tokens === undefined ? previous?.outputTokens ?? 0 : output_tokens;
  const cacheRead = cache_read_input_tokens === undefined ? previous?.cacheRead ?? 0 : cache_read_input_tokens;
  const cacheWrite = cache_creation_input_tokens === undefined ? previous?.cacheWrite ?? 0 : cache_creation_input_tokens;
  if (!counter(inputTokens) || !counter(outputTokens) || !counter(inputTokens + outputTokens)
    || !counter(cacheRead) || !counter(cacheWrite)) return;
  return { inputTokens, outputTokens, cacheRead, cacheWrite, costOverride: cost ?? previous?.costOverride };
}

function validTimestamp(value: unknown): value is number {
  return counter(value) && Number.isFinite(new Date(value).getTime());
}

function isTurn(row: unknown): row is Turn {
  if (!isRecord(row) || !isRecord(row.usage)) return false;
  const usage = row.usage;
  return typeof row.turnId === 'string' && !!row.turnId && typeof row.sessionId === 'string'
    && typeof row.provider === 'string' && isRuntimeProvider(row.provider)
    && typeof row.workspace === 'string' && typeof row.model === 'string'
    && validTimestamp(row.timestamp) && costValue(row.cost)
    && counter(usage.inputTokens) && counter(usage.outputTokens) && counter(usage.totalTokens)
    && counter(usage.cacheReadTokens) && counter(usage.cacheWriteTokens);
}

function dayKey(timestamp: number) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function reviseDay(value: unknown, turn: Turn, prior?: Turn) {
  const day = value === undefined
    ? { cost: 0, inputTokens: 0, outputTokens: 0, sessions: 0, modelsUsed: [] }
    : value;
  if (!isRecord(day) || !costValue(day.cost) || !counter(day.inputTokens)
    || !counter(day.outputTokens) || !counter(day.sessions)
    || !Array.isArray(day.modelsUsed) || !day.modelsUsed.every(m => typeof m === 'string')) return;
  // Subtract the old estimate before adding its replacement. Rounding in
  // earlier revisions can leave a tiny negative remainder for a zero-cost turn.
  const remainder = day.cost - (prior?.cost ?? 0);
  if (remainder < -Number.EPSILON * Math.max(1, day.cost)) return;
  const cost = Math.max(0, remainder) + turn.cost;
  const inputTokens = day.inputTokens + (turn.usage.inputTokens - (prior?.usage.inputTokens ?? 0));
  const outputTokens = day.outputTokens + (turn.usage.outputTokens - (prior?.usage.outputTokens ?? 0));
  if (!costValue(cost) || !counter(inputTokens) || !counter(outputTokens)) return;
  return {
    ...day, cost, inputTokens, outputTokens,
    sessions: day.sessions + (prior ? 0 : 1),
    modelsUsed: day.modelsUsed.includes(turn.model) ? day.modelsUsed : [...day.modelsUsed, turn.model],
  };
}

function turnIndex(rows: unknown[], input: UsageRecordInput) {
  // Revisions usually target the most recently appended turn.
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (isRecord(row) && row.turnId === input.turnId && row.provider === input.provider
      && row.workspace === input.workspace) return index;
  }
  return -1;
}

function emptyTokens(): Tokens {
  return { inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, totalTokens: 0 };
}

function countTokens(total: Tokens, usage: Tokens) {
  total.inputTokens += usage.inputTokens;
  total.outputTokens += usage.outputTokens;
  total.cacheWriteTokens += usage.cacheWriteTokens;
  total.cacheReadTokens += usage.cacheReadTokens;
  total.totalTokens += usage.totalTokens;
}

// Pre-binding rows and the legacy all-project daily map do not identify a
// workspace. Keep them intact for rollback, never relabel them with the active path.
function projectUsage(rows: unknown[], workspace: string) {
  const sessions = new Map<string, Turn>();
  const days = new Map<string, { cost: number; usage: Tokens; models: Set<string>; ids: Set<string> }>();
  const models = new Map<string, { cost: number; usage: Tokens; ids: Set<string> }>();
  const totalUsage = emptyTokens();
  let estimatedCost = 0;
  for (const row of rows) {
    if (!isTurn(row) || row.workspace !== workspace) continue;
    const key = JSON.stringify([row.provider, row.sessionId, row.sessionId ? '' : row.turnId]);
    const current = sessions.get(key);
    const usage = current?.usage ?? emptyTokens();
    countTokens(usage, row.usage);
    const latest = current && current.timestamp > row.timestamp ? current : row;
    sessions.set(key, {
      turnId: latest.turnId, provider: latest.provider, sessionId: latest.sessionId, workspace,
      timestamp: latest.timestamp, model: latest.model, usage, cost: (current?.cost ?? 0) + row.cost,
    });
    countTokens(totalUsage, row.usage);
    estimatedCost += row.cost;

    const date = dayKey(row.timestamp);
    const day = days.get(date) ?? { cost: 0, usage: emptyTokens(), models: new Set<string>(), ids: new Set<string>() };
    day.cost += row.cost;
    day.models.add(row.model);
    day.ids.add(key);
    countTokens(day.usage, row.usage);
    days.set(date, day);

    const model = models.get(row.model) ?? { cost: 0, usage: emptyTokens(), ids: new Set<string>() };
    model.cost += row.cost;
    model.ids.add(key);
    countTokens(model.usage, row.usage);
    models.set(row.model, model);
  }
  return {
    totalUsage, estimatedCost, totalSessions: sessions.size,
    sessions: [...sessions.values()].sort((a, b) => b.timestamp - a.timestamp).slice(0, 100),
    dailyUsage: [...days].map(([date, day]) => ({
      date, sessions: day.ids.size, cost: day.cost, usage: day.usage, modelsUsed: [...day.models],
    })).sort((a, b) => a.date.localeCompare(b.date)),
    byModel: [...models].map(([model, m]) => ({
      model, totalCost: m.cost, inputTokens: m.usage.inputTokens, outputTokens: m.usage.outputTokens,
      totalTokens: m.usage.totalTokens, cacheCreationTokens: m.usage.cacheWriteTokens,
      cacheReadTokens: m.usage.cacheReadTokens, sessionCount: m.ids.size,
    })),
  };
}

export class UsageStatisticsService {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly getWorkspacePath: () => string,
  ) {}

  estimateCost(model: string, inputTokens: number, outputTokens: number, cacheRead: number, cacheWrite: number): number {
    const id = model.toLowerCase();
    const defaults = claudeFivePricing(id) ?? Object.entries(MODEL_PRICING).find(([key]) => id.startsWith(key))?.[1]
      ?? { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
    // User-configured pricing overrides defaults per field; unset fields fall back to the default rate.
    const custom = getCustomModelPricing(model);
    const pricing = {
      input:      custom?.inputCostPer1M      ?? defaults.input,
      output:     custom?.outputCostPer1M     ?? defaults.output,
      cacheRead:  custom?.cacheReadCostPer1M  ?? defaults.cacheRead,
      cacheWrite: custom?.cacheWriteCostPer1M ?? defaults.cacheWrite,
    };
    return (
      (inputTokens  * pricing.input      / 1_000_000) +
      (outputTokens * pricing.output     / 1_000_000) +
      (cacheRead    * pricing.cacheRead  / 1_000_000) +
      (cacheWrite   * pricing.cacheWrite / 1_000_000)
    );
  }

  recordUsage(input: UsageRecordInput): { cost: number } {
    const timestamp = input.timestamp ?? Date.now();
    if (!validTimestamp(timestamp) || !counter(input.inputTokens) || !counter(input.outputTokens)
      || !counter(input.cacheWrite) || !counter(input.cacheRead) || typeof input.model !== 'string'
      || typeof input.turnId !== 'string' || !input.turnId || !isRuntimeProvider(input.provider)
      || typeof input.sessionId !== 'string' || typeof input.workspace !== 'string') return { cost: 0 };

    const cost = input.costOverride ?? this.estimateCost(input.model, input.inputTokens, input.outputTokens, input.cacheRead, input.cacheWrite);
    if (!costValue(cost) || !counter(input.inputTokens + input.outputTokens)) return { cost: 0 };
    const previous = this.context.globalState.get<unknown>('ccg.usageStats');
    const stored = previous === undefined ? { sessions: [], dailyMap: {} } : previous;
    if (!isRecord(stored) || !Array.isArray(stored.sessions) || !isRecord(stored.dailyMap)) return { cost };

    // Native IDs can arrive after the first usage line. Revisions belong to the
    // original turn and billing day even if another request has since completed.
    const rows: unknown[] = stored.sessions;
    const index = turnIndex(rows, input);
    const row = rows[index];
    const prior = isTurn(row) ? row : undefined;
    if (index >= 0 && !prior) return { cost };
    if (prior?.sessionId && input.sessionId && input.sessionId !== prior.sessionId) return { cost };
    const turn = {
      turnId: input.turnId, provider: input.provider, workspace: input.workspace,
      sessionId: input.sessionId || prior?.sessionId || '', timestamp: prior?.timestamp ?? timestamp,
      model: input.model, cost,
      usage: {
        inputTokens: input.inputTokens, outputTokens: input.outputTokens,
        cacheWriteTokens: input.cacheWrite, cacheReadTokens: input.cacheRead,
        totalTokens: input.inputTokens + input.outputTokens,
      },
    };
    const date = dayKey(turn.timestamp);
    const day = reviseDay(stored.dailyMap[date], turn, prior);
    if (!day) return { cost };
    if (index < 0) rows.push(turn);
    else rows[index] = turn;
    stored.dailyMap[date] = day;
    void this.context.globalState.update('ccg.usageStats', stored).then(undefined, () => {
      void vscode.window.showWarningMessage('Could not save usage statistics. Check VS Code storage permissions.');
    });
    return { cost };
  }

  postUsageUpdate(
    webview: vscode.Webview,
    inputTokens: number,
    options?: { maxTokens?: number; model?: string; provider?: string },
  ): void {
    const maxTokens = this.resolveMaxTokens(options);
    webview.postMessage({ type: 'usage_update', content: JSON.stringify({
      percentage: Math.min(100, maxTokens > 0 ? (inputTokens / maxTokens) * 100 : 0),
      usedTokens: inputTokens,
      maxTokens,
    })});
  }

  private resolveMaxTokens(options?: { maxTokens?: number; model?: string; provider?: string }): number {
    if (typeof options?.maxTokens === 'number' && options.maxTokens > 0) {
      return options.maxTokens;
    }
    if (options?.provider === 'claude' && /\[1m\]$/i.test(options.model ?? '')) return 1_000_000;
    try {
      // Lazy require to avoid circular imports at module load time.
      const { getCustomContextWindow } = require('./customContextWindowStore') as typeof import('./customContextWindowStore');
      const provider = options?.provider || 'codex';
      const model = options?.model || '';
      const custom = model ? getCustomContextWindow(provider, model) : undefined;
      if (typeof custom === 'number' && custom > 0) return custom;
    } catch { /* ignore */ }
    return 200000;
  }

  postStatistics(webview: vscode.Webview): void {
    const stats = this.buildStatistics();
    webview.postMessage({ type: 'update_usage_statistics', content: JSON.stringify(stats) });
  }

  private buildStatistics() {
    const stored = this.context.globalState.get<unknown>('ccg.usageStats');
    const rows: unknown[] = isRecord(stored) && Array.isArray(stored.sessions) ? stored.sessions : [];
    const workspace = this.getWorkspacePath();
    const workspacePath = workspace || os.homedir();
    return {
      projectPath: workspacePath,
      projectName: path.basename(workspacePath),
      ...projectUsage(rows, workspace),
      weeklyComparison: {
        currentWeek: { sessions: 0, cost: 0, tokens: 0 },
        lastWeek: { sessions: 0, cost: 0, tokens: 0 },
        trends: { sessions: 0, cost: 0, tokens: 0 },
      },
      lastUpdated: Date.now(),
    };
  }
}
