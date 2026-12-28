import type { ChatBinding, ChatSessions } from './ChatSessions';
import type { TurnMeasurement, UsageStatisticsService } from './UsageStatisticsService';

type Request = ReturnType<ChatSessions['track']>;
export type MeterSource = 'sample' | 'result' | false;
export interface ContextReading { totalTokens: number; maxTokens: number; model?: string }

interface Reading {
  used: number;
  model: string;
  selection: string;
  supplier?: string;
  maxTokens?: number;
}

interface State {
  last?: Reading;
  turnSelection?: string;
  query?: Request['sent'];
  turn?: Request['sent'];
  terminal?: boolean;
}

function contextModel(requested: string, reported: string) {
  // The SDK strips the CLI suffix. Never transfer it to a different base model.
  return !reported || requested.replace(/\[1m\]$/i, '') === reported ? requested : reported;
}

/** Current prompt occupancy and whole-turn billing have different lifetimes. */
export class ContextMeter {
  private readonly states = new WeakMap<ChatBinding, State>();

  constructor(private readonly usage: Pick<UsageStatisticsService, 'postUsageUpdate'>) {}

  private state(binding: ChatBinding) {
    let state = this.states.get(binding);
    if (!state) {
      state = {};
      this.states.set(binding, state);
    }
    return state;
  }

  private publish(binding: ChatBinding, reading: Pick<Reading, 'used' | 'model' | 'maxTokens'>) {
    this.usage.postUsageUpdate(binding.page.view, reading.used, {
      provider: binding.provider, model: reading.model, maxTokens: reading.maxTokens,
    });
  }

  restore(binding: ChatBinding) {
    const last = this.states.get(binding)?.last;
    if (last && last.selection === binding.model && last.supplier === (binding.supplierId || undefined)) {
      this.publish(binding, last);
    }
  }

  begin(binding: ChatBinding) {
    if (binding.provider !== 'claude') return;
    const state = this.state(binding);
    state.query = undefined;
    // The picker may use an alias while the SDK reports a concrete model ID.
    state.turnSelection = binding.model;
  }

  observe(request: Request, value: TurnMeasurement, source: MeterSource) {
    if (!source) return;
    const { binding, sent, model } = request;
    if (binding.provider !== 'claude') {
      this.publish(binding, { used: value.inputTokens, model });
      return;
    }
    const state = this.state(binding);
    // A result may aggregate several API calls. Use it only on result-only turns.
    if (state.turn === sent && (state.terminal || source === 'result')) {
      if (source === 'result') state.terminal = true;
      return;
    }
    const used = value.inputTokens + value.cacheRead + value.cacheWrite;
    if (!Number.isSafeInteger(used) || used <= 0) return;
    const selected = contextModel(sent.model, model);
    const prior = state.last;
    const maxTokens = prior && prior.model === selected && prior.supplier === sent.supplierId
      ? prior.maxTokens : undefined;
    state.query = undefined;
    state.turn = sent;
    state.terminal = source === 'result';
    state.last = { used, model: selected, selection: state.turnSelection ?? binding.model, supplier: sent.supplierId, maxTokens };
    this.restore(binding);
  }

  // A dialog can outlive a turn, selection or Webview. Its result is useful to
  // the meter only while it still describes the latest prompt on this page.
  query(request: Request) {
    const { binding, sent } = request;
    if (binding.provider !== 'claude') return;
    const { model, supplierId, sessionId, page } = binding;
    const { view } = page;
    const state = this.state(binding);
    state.query = sent;
    return (data?: ContextReading) => {
      if (state.query !== sent) return;
      state.query = undefined;
      if (!data || page.view !== view || binding.sessionId !== sessionId
        || binding.model !== model || binding.supplierId !== supplierId) return;
      const selected = contextModel(sent.model, data.model ?? '');
      if (sent.model && selected !== sent.model) return;
      state.last = { used: data.totalTokens, model: selected, selection: model, supplier: sent.supplierId, maxTokens: data.maxTokens };
      this.publish(binding, state.last);
    };
  }
}
