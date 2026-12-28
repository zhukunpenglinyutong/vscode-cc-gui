import { createHash } from 'crypto';
import { findNodeAtLocation, parseTree, type Node } from 'jsonc-parser/lib/esm/main';
import { isRecord } from '../fileUndoPlan';

export type Fields = Record<string, unknown>;
export type Source = {
  provider: 'claude' | 'codex';
  scope: 'GLOBAL' | 'PROJECT' | 'PROJECT_LOCAL';
  location: string;
  format: 'settings-json' | 'hooks-json' | 'config-toml';
};
export type Entry = {
  event: string;
  managedKey: string;
  matcher?: string;
  command: string;
  enabled: boolean;
};
export class HookError extends Error {}
export function check(condition: unknown, code = 'INVALID_REQUEST'): asserts condition {
  if (!condition) throw new HookError(code);
}
export function issue(error: unknown, fallback = 'READ_FAILED') {
  return error instanceof HookError ? error.message : fallback;
}
export function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function checkKeys(node: Node, depth = 0) {
  check(depth < 64, 'INVALID_JSON');
  const seen = new Set<string>();
  for (const child of node.children ?? []) {
    if (child.type === 'property') {
      const key: unknown = child.children?.[0]?.value;
      check(typeof key === 'string' && !seen.has(key), 'INVALID_JSON');
      seen.add(key);
    }
    if (child.type === 'number') {
      const n: unknown = child.value;
      check(typeof n === 'number' && Number.isFinite(n) && (!Number.isInteger(n) || Number.isSafeInteger(n)), 'INVALID_JSON');
    }
    checkKeys(child, depth + 1);
  }
}

export function parseObject(content: string) {
  try {
    const value: unknown = JSON.parse(content);
    const tree = parseTree(content);
    check(tree && isRecord(value), 'SETTINGS_NOT_OBJECT');
    checkKeys(tree);
    return { value, tree };
  } catch (error) {
    throw new HookError(issue(error, 'INVALID_JSON'));
  }
}

// Render only the hooks node. The Webview never receives top-level credentials,
// nor may it submit a sibling setting via save or restore.
export function jsonDocument(content: string, format: Source['format']) {
  const { value, tree } = parseObject(content);
  if (format === 'hooks-json') {
    check(Object.keys(value).every(k => k === 'hooks' || k === 'description'), 'CODEX_HOOK_FILE_FIELDS_INVALID');
  }
  const node = findNodeAtLocation(tree, ['hooks']);
  const hooks = node ? value.hooks : {};
  check(isRecord(hooks), 'HOOKS_NOT_OBJECT');
  const fragment = node ? content.slice(node.offset, node.offset + node.length) : '{}';
  const editor = '{"hooks": ' + fragment + '}';
  const replace = (raw: string) => {
    if (node) return content.slice(0, node.offset) + raw + content.slice(node.offset + node.length);
    const end = tree.offset + tree.length - 1;
    return content.slice(0, end) + (tree.children?.length ? ',' : '') + '"hooks": ' + raw + content.slice(end);
  };
  function merge(draft: string) {
    const parsed = parseObject(draft);
    const next = findNodeAtLocation(parsed.tree, ['hooks']);
    check(next && isRecord(parsed.value.hooks) && Object.keys(parsed.value).length === 1, 'HOOKS_NOT_OBJECT');
    return replace(draft.slice(next.offset, next.offset + next.length));
  }
  // A source with no hooks key has a blank private backup. Only an authenticated
  // restore can remove the exact suffix we inserted into the original object.
  function restore(draft: string) {
    if (draft !== '') return merge(draft);
    const suffix = (tree.children?.length === 1 ? '' : ',') + '"hooks": ' + fragment;
    const end = tree.offset + tree.length - 1;
    check(node && content.slice(end - suffix.length, end) === suffix, 'HOOK_RESTORE_CONFLICT');
    return content.slice(0, end - suffix.length) + content.slice(end);
  }
  return { editor, hooks, merge, replace, restore, backup: node ? editor : '' };
}

// Avoid leaking arguments, headers, URLs or inline scripts into the catalog.
export function commandLabel(handler: Fields) {
  const command = process.platform === 'win32' && typeof handler.commandWindows === 'string'
    ? handler.commandWindows : handler.command;
  if (handler.type === 'mcp_tool') {
    check(typeof handler.server === 'string' && typeof handler.tool === 'string', 'CODEX_COMMANDS_INVALID');
    return 'mcp_tool';
  }
  if (handler.type !== 'command') {
    check(typeof handler.type === 'string' && /^[a-z_]+$/i.test(handler.type), 'TYPE_MISSING');
    return handler.type;
  }
  check(typeof command === 'string' && command.trim(), 'COMMAND_MISSING');
  const name = command.trim().split(/\s/, 1)[0];
  return /^[a-z0-9][\w.-]{0,40}$/i.test(name) ? name + (command.trim() === name ? '' : ' …') : 'command';
}

// An escaped or quoted separator is part of the secret. An unfinished
// quote must hide the rest of the value, including any line breaks.
function endOfValue(text: string, start: number) {
  let quote = '';
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (char === '\\') i++;
    else if (quote) {
      if (char === quote) quote = '';
    } else if (char === '"' || char === "'") quote = char;
    else if (',;\r\n'.includes(char)) return i;
  }
  return text.length;
}

const sensitiveName = /api[_-]?key|token|secret|password|authorization|credential/i;

// Regex separators and CLI flags have no reliable end-of-value delimiter.
// Never display the remainder of an unrecognized credential expression.
function unsafeFragment(fragment: string) {
  return sensitiveName.test(fragment) || /\bBearer(?!\s+<redacted>(?:$|[\s,;]))/i.test(fragment);
}

export function matcher(group: Fields) {
  const original = group.matcher;
  check(original === undefined || typeof original === 'string', 'CODEX_MATCHER_INVALID');
  if (!original) return original;
  const matcher = original.replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]+(?=$|[\s,;])/gi, '$1<redacted>');
  // Match each complete name once, even for a long prefix. Identity uses
  // the original slot, so the catalog and toggle can share this masked text.
  const assignment = /(?<![\w-])([\w-]+)["']?\s*(?::|=|\\u003d)\s*/gi;
  let masked = '';
  let offset = 0;
  for (let match; (match = assignment.exec(matcher));) {
    if (!sensitiveName.test(match[1])) continue;
    if (unsafeFragment(matcher.slice(offset, match.index))) return '<redacted>';
    masked += matcher.slice(offset, assignment.lastIndex) + '<redacted>';
    offset = endOfValue(matcher, assignment.lastIndex);
    assignment.lastIndex = offset;
  }
  const remaining = matcher.slice(offset);
  return unsafeFragment(remaining) ? '<redacted>' : masked + remaining;
}
