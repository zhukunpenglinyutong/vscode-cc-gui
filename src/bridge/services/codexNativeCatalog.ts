import { relative, isAbsolute } from 'path';
import { inWorkspace } from './ClaudeRuntime';
import { isRecord } from './codemossJsonStore';

type Row = Record<string, unknown>;

function nameOf(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 256 && !/[\u0000-\u001f]/.test(value);
}

export function nativeModels(rows: unknown[]) {
  const result = [];
  for (const row of rows) {
    if (!isRecord(row) || row.hidden === true || row.isHidden === true) continue;
    const id = row.model ?? row.id ?? row.slug;
    if (!nameOf(id) || /\s/.test(id)) continue;
    const supportedReasoningEfforts = Array.isArray(row.supportedReasoningEfforts)
      ? row.supportedReasoningEfforts.map(item => isRecord(item) ? item.reasoningEffort : item).filter(nameOf)
      : [];
    const label = row.displayName ?? row.name;
    result.push({ id, displayName: nameOf(label) ? label : id, supportedReasoningEfforts,
      description: typeof row.description === 'string' ? row.description.slice(0, 2048) : '' });
  }
  return result;
}

/** Drop broken entries individually. Native diagnostics can include raw SKILL.md content. */
export function nativeSkills(rows: unknown[], cwd: string) {
  const skills = [];
  let incomplete = false;
  for (const row of rows) {
    if (!isRecord(row)) { incomplete = true; continue; }
    if (row.cwd !== undefined && (typeof row.cwd !== 'string' || !isAbsolute(row.cwd) || relative(cwd, row.cwd) !== '')) {
      throw new Error('Invalid skill workspace');
    }
    if (Array.isArray(row.errors) && row.errors.length) incomplete = true;
    for (const item of Array.isArray(row.skills) ? row.skills : [row]) {
      if (!isRecord(item) || !nameOf(item.name) || typeof item.path !== 'string' || !item.path.trim()
          || /[\r\n\0]/.test(item.path) || item.enabled !== undefined && typeof item.enabled !== 'boolean') {
        incomplete = true;
        continue;
      }
      const project = item.scope === 'repo' || (item.scope === undefined && inWorkspace(cwd, item.path));
      skills.push({ name: item.name, path: item.path, enabled: item.enabled !== false, scope: project ? 'repo' : 'user',
        description: typeof item.description === 'string' ? item.description.slice(0, 1024) : '' });
    }
  }
  return [{ skills, errors: incomplete ? [{ message: 'Some Codex skills could not be read. Check SKILL.md and refresh.' }] : [] }];
}

const statuses = new Set(['notStarted', 'starting', 'connected', 'authenticationRequired', 'failed', 'cancelled', 'disabled']);

export function nativeServers(rows: unknown[]) {
  return rows.map(row => {
    if (!isRecord(row) || !nameOf(row.name)) throw new Error('Invalid MCP catalog');
    const tools = isRecord(row.tools) ? Object.keys(row.tools).filter(nameOf) : [];
    const runtimeStatus = typeof row.runtimeStatus === 'string' && statuses.has(row.runtimeStatus)
      ? row.runtimeStatus : tools.length ? 'connected' : 'unknown';
    return { name: row.name, runtimeStatus, tools };
  });
}

function duration(entry?: Row) {
  const minutes = entry?.windowDurationMins;
  return typeof minutes === 'number' && Number.isSafeInteger(minutes) && minutes > 0 ? minutes : undefined;
}

function quotaWindow(label: string, defaultHours: number, entry?: Row) {
  const minutes = duration(entry);
  const value = entry?.usedPercent;
  const usedPercent = typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  const reset = entry?.resetsAt;
  const resetsAt = typeof reset === 'number' && Number.isSafeInteger(reset) && reset > 0 ? reset * 1000 : null;
  return { windowLabel: label, windowHours: minutes ? Math.max(1, Math.round(minutes / 60)) : defaultHours,
    usedPercent, remainingPercent: usedPercent === null ? null : Math.max(0, 100 - usedPercent), resetsAt, usedTokens: 0 };
}

/** Query only the current app-server. A cached rollout may belong to a previous login. */
export function nativeQuota(value: unknown) {
  const result = isRecord(value) ? value : {};
  const apiKey = result.reasonCode === 'api_key_mode';
  const limits = !apiKey && isRecord(result.rateLimits) ? result.rateLimits : {};
  const primary = isRecord(limits.primary) ? limits.primary : undefined;
  const secondary = isRecord(limits.secondary) ? limits.secondary : undefined;
  const reverse = duration(primary) === 10080 || duration(secondary) === 300;
  const fiveHour = quotaWindow('5h', 5, reverse ? secondary : primary);
  const weekly = quotaWindow('weekly', 168, reverse ? primary : secondary);
  const available = fiveHour.usedPercent !== null || weekly.usedPercent !== null;
  return {
    status: available ? 'ok' : 'unavailable', fetchedAt: Date.now(), source: available ? 'native' : 'none',
    reasonCode: apiKey ? 'api_key_mode' : undefined, windows: { fiveHour, weekly },
    planType: available && nameOf(limits.planType) ? limits.planType : undefined,
  };
}
