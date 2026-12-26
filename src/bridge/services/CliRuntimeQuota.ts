import { isRecord } from './fileUndoPlan';

type Data = Record<string, unknown>;

const buckets = ['gemini-5h', 'gemini-weekly', 'gemini-argon-wtu-weekly', '3p-5h', '3p-weekly'];

function agyQuota(data: Data, fetchedAt: number) {
  const unavailable = { status: 'unavailable', reasonCode: 'query_failed' };
  if (data.status === 'unavailable') {
    if (data.reasonCode === 'cli_outdated') return { status: 'unavailable', reasonCode: 'cli_outdated', minimumVersion: '1.5.22' };
    if (['auth_required', 'cli_missing', 'timeout', 'no_quota'].some(code => code === data.reasonCode)) {
      return { status: 'unavailable', reasonCode: data.reasonCode };
    }
    return unavailable;
  }
  const command = data.command;
  if (data.status !== 'SUCCESS' || !isRecord(command) || command.name !== 'usage'
    || !isRecord(command.data) || !Array.isArray(command.data.groups)) return unavailable;
  const byId = new Map<string, Data>();
  for (const group of command.data.groups) {
    if (!isRecord(group) || !Array.isArray(group.buckets)) continue;
    for (const row of group.buckets) {
      if (!isRecord(row)) continue;
      const { id, remaining_fraction: fraction, reset_time } = row;
      if (typeof id !== 'string' || !buckets.includes(id) || byId.has(id) || typeof fraction !== 'number'
        || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) continue;
      const reset = typeof reset_time === 'string' ? Date.parse(reset_time) : NaN;
      byId.set(id, { id, remainingPercent: fraction * 100, resetsAt: reset > fetchedAt ? reset : undefined });
    }
  }
  const windows = buckets.flatMap(key => byId.get(key) ?? []);
  return windows.length ? { status: 'ok', fetchedAt, windows } : { status: 'unavailable', reasonCode: 'no_quota' };
}

function percentage(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

function label(value: unknown) {
  if (typeof value === 'string' && /^[\w .-]{1,80}$/.test(value)) return value;
}

/** Only displayable quota fields may cross into the Webview. In particular
 * upstream unavailable.message may contain raw login errors or CLI stderr. */
export function cliQuota(provider: string, model: string, value: unknown): Data {
  const data = isRecord(value) ? value : {};
  if (provider === 'gemini') return agyQuota(data, Date.now());
  const requested_model = provider === 'omp' ? model : undefined;
  const unavailable = { provider, requested_model, present: false, unavailable: true };
  if (data.provider !== provider || data.present !== true || !percentage(data.capacity_pct)
    || !Array.isArray(data.windows)) return unavailable;
  const windows: Data[] = [];
  for (const row of data.windows) {
    if (!isRecord(row) || !label(row.id) || !percentage(row.used_pct)) continue;
    const reset = typeof row.reset_at === 'string' ? Date.parse(row.reset_at) : NaN;
    windows.push({ id: row.id, used_pct: row.used_pct, period_type: label(row.period_type),
      reset_at: Number.isFinite(reset) ? new Date(reset).toISOString() : undefined });
  }
  if (!windows.length) return unavailable;
  return { provider, requested_model, present: true, capacity_pct: data.capacity_pct, level: label(data.level),
    windows, period_type: windows[0].period_type, reset_at: windows[0].reset_at };
}
