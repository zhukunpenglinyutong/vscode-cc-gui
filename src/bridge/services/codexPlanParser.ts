/**
 * Extracts `tools.update_plan(...)` snapshots from Codex Responses API `exec`
 * custom_tool_call scripts without evaluating JavaScript. Only a reachable
 * literal may become a plan. Native and replayed plans share normalization.
 */

import { isIdentifierPart, lastReachablePlanArgument, skipTrivia } from './codexExecSourceOrder.ts';

const INVALID = Symbol('invalid-js-literal');

type JsLiteral = string | number | boolean | null | undefined | JsLiteral[] | { [key: string]: JsLiteral };

function isIdentifierStart(char: string | undefined): boolean {
  return /[A-Za-z_$]/.test(char ?? '');
}

function parseJavaScriptLiteral(source: string, start: number): { value: JsLiteral; nextIndex: number } | null {
  let cursor = start;

  function parseStringLiteral(): string | typeof INVALID {
    const quote = source[cursor++];
    let value = '';
    while (cursor < source.length) {
      const current = source[cursor++];
      if (current === quote) return value;
      if (quote === '`' && current === '$' && source[cursor] === '{') return INVALID;
      if (current !== '\\' || cursor >= source.length) {
        value += current;
        continue;
      }

      const escaped = source[cursor++];
      const simpleEscapes: Record<string, string> = {
        b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', 0: '\0',
      };
      if (Object.prototype.hasOwnProperty.call(simpleEscapes, escaped)) {
        value += simpleEscapes[escaped];
      } else if (escaped === 'x' || escaped === 'u') {
        const length = escaped === 'x' ? 2 : 4;
        const hex = source.slice(cursor, cursor + length);
        if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) return INVALID;
        value += String.fromCharCode(Number.parseInt(hex, 16));
        cursor += length;
      } else if (escaped === '\r') {
        if (source[cursor] === '\n') cursor += 1;
      } else if (escaped !== '\n') {
        value += escaped;
      }
    }
    return INVALID;
  }

  function parseIdentifier(): string | typeof INVALID {
    if (!isIdentifierStart(source[cursor])) return INVALID;
    const startIndex = cursor++;
    while (isIdentifierPart(source[cursor])) cursor += 1;
    return source.slice(startIndex, cursor);
  }

  function parseArray(depth: number): JsLiteral[] | typeof INVALID {
    const values: JsLiteral[] = [];
    cursor += 1;
    while (cursor < source.length) {
      cursor = skipTrivia(source, cursor);
      if (source[cursor] === ']') {
        cursor += 1;
        return values;
      }
      const value = parseValue(depth + 1);
      if (value === INVALID) return INVALID;
      values.push(value);
      cursor = skipTrivia(source, cursor);
      if (source[cursor] === ',') {
        cursor += 1;
        continue;
      }
      if (source[cursor] !== ']') return INVALID;
    }
    return INVALID;
  }

  function parseObject(depth: number): { [key: string]: JsLiteral } | typeof INVALID {
    const value: { [key: string]: JsLiteral } = Object.create(null);
    cursor += 1;
    while (cursor < source.length) {
      cursor = skipTrivia(source, cursor);
      if (source[cursor] === '}') {
        cursor += 1;
        return value;
      }

      const key = source[cursor] === '"' || source[cursor] === "'" || source[cursor] === '`'
        ? parseStringLiteral()
        : parseIdentifier();
      if (key === INVALID || typeof key !== 'string') return INVALID;
      cursor = skipTrivia(source, cursor);
      if (source[cursor] !== ':') return INVALID;
      cursor = skipTrivia(source, cursor + 1);
      const propertyValue = parseValue(depth + 1);
      if (propertyValue === INVALID) return INVALID;
      value[key] = propertyValue;
      cursor = skipTrivia(source, cursor);
      if (source[cursor] === ',') {
        cursor += 1;
        continue;
      }
      if (source[cursor] !== '}') return INVALID;
    }
    return INVALID;
  }

  function parseValue(depth = 0): JsLiteral | typeof INVALID {
    if (depth > 24) return INVALID;
    cursor = skipTrivia(source, cursor);
    const current = source[cursor];
    if (current === '"' || current === "'" || current === '`') return parseStringLiteral();
    if (current === '{') return parseObject(depth);
    if (current === '[') return parseArray(depth);

    const numberMatch = source.slice(cursor).match(/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (numberMatch) {
      cursor += numberMatch[0].length;
      return Number(numberMatch[0]);
    }

    const identifier = parseIdentifier();
    if (identifier === 'true') return true;
    if (identifier === 'false') return false;
    if (identifier === 'null') return null;
    if (identifier === 'undefined') return undefined;
    return INVALID;
  }

  const value = parseValue();
  return value === INVALID ? null : { value, nextIndex: cursor };
}

export function normalizePlanStatus(status: unknown): string {
  const value = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (value === 'completed' || value === 'done') return 'completed';
  if (value === 'in_progress' || value === 'in-progress' || value === 'active' || value === 'running') {
    return 'in_progress';
  }
  return 'pending';
}

export function normalizeUpdatePlanInput(input: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...input };
  const plan = Array.isArray(normalized.plan) ? normalized.plan : [];
  normalized.plan = plan
    .map((row: unknown) => {
      if (!isRecord(row)) return null;
      const content =
        (typeof row.content === 'string' && row.content.trim()) ? row.content.trim() :
        (typeof row.step === 'string' && row.step.trim()) ? row.step.trim() :
        (typeof row.title === 'string' && row.title.trim()) ? row.title.trim() :
        (typeof row.text === 'string' && row.text.trim()) ? row.text.trim() :
        '';
      if (!content) return null;
      return {
        ...row,
        content,
        step: content,
        status: normalizePlanStatus(row.status),
      };
    })
    .filter(Boolean);
  return normalized;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function extractUpdatePlanFromResponseItemPayload(payload: unknown): Record<string, unknown> | null {
  if (!isRecord(payload) || payload.type !== 'custom_tool_call'
      || typeof payload.name !== 'string' || payload.name.toLowerCase() !== 'exec') return null;
  const source = isRecord(payload.input) ? payload.input.code : payload.input;
  if (typeof source !== 'string') return null;
  const start = lastReachablePlanArgument(source);
  if (start < 0) return null;
  const parsed = parseJavaScriptLiteral(source, start);
  if (!parsed || !isRecord(parsed.value) || !Array.isArray(parsed.value.plan)) return null;
  let end = skipTrivia(source, parsed.nextIndex);
  if (source[end] === ',') end = skipTrivia(source, end + 1);
  return source[end] === ')' ? normalizeUpdatePlanInput(parsed.value) : null;
}
