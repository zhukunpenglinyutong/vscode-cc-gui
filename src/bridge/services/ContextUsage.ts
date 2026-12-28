import type { Webview } from 'vscode';
import { callWindowArgs, callWindowFunction } from '../handlers/helpers';
import { isRecord } from './fileUndoPlan';
import type { ContextReading } from './ContextMeter';

export function contextDialogId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(value);
}

function rows(value: unknown, fields: string[]) {
  return Array.isArray(value) && value.every((row: unknown) =>
    isRecord(row) && Number.isFinite(row.tokens) && fields.every(key => typeof row[key] === 'string'));
}

function validUsage(data: unknown): data is ContextReading {
  if (!isRecord(data) || !rows(data.categories, ['name', 'color'])
    || typeof data.totalTokens !== 'number' || !Number.isSafeInteger(data.totalTokens) || data.totalTokens < 0
    || typeof data.maxTokens !== 'number' || !Number.isSafeInteger(data.maxTokens) || data.maxTokens <= 0) return false;
  if (data.model !== undefined && typeof data.model !== 'string') return false;
  if (data.gridRows !== undefined && (!Array.isArray(data.gridRows) ||
    !data.gridRows.every((row: unknown) => rows(row, ['color', 'categoryName'])))) return false;
  for (const key of ['rawMaxTokens', 'percentage', 'autoCompactThreshold']) {
    if (data[key] !== undefined && !Number.isFinite(data[key])) return false;
  }
  if (data.skills !== undefined && (!isRecord(data.skills)
    || !rows(data.skills.skillFrontmatter, ['name', 'source'])
    || ![data.skills.tokens, data.skills.totalSkills, data.skills.includedSkills].every(Number.isFinite))) return false;
  return (data.memoryFiles === undefined || rows(data.memoryFiles, ['path', 'type']))
    && (data.agents === undefined || rows(data.agents, ['agentType', 'source']))
    && (data.mcpTools === undefined || rows(data.mcpTools, ['name', 'serverName']));
}

export function contextFailure(view: Webview, id: string) {
  callWindowArgs(view, 'onContextUsageError', ['Unable to read context usage. Retry.', id]);
}

// v0.7 prints a JSON line without the dialog id. As in ContextHandler.java,
// capture it at dispatch and settle only on the owning daemon's terminal event.
export class ContextUsage {
  private data?: ContextReading;
  constructor(private readonly view: Webview, private readonly id: string,
    private readonly onReading?: (reading?: ContextReading) => void) {}

  read(line: string) {
    if (!line.trimStart().startsWith('{')) return;
    let payload: unknown;
    try { payload = JSON.parse(line); }
    catch { return; } // Other daemon diagnostics are not a response.
    if (isRecord(payload) && payload.success === true && validUsage(payload.data)) this.data = payload.data;
  }

  finish(success: boolean) {
    this.onReading?.(success ? this.data : undefined);
    if (!success || !this.data) return contextFailure(this.view, this.id);
    callWindowFunction(this.view, 'showContextUsageDialog', { success, requestId: this.id, data: this.data });
  }
}
