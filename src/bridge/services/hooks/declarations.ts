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

export function matcher(group: Fields) {
  const matcher = group.matcher;
  check(matcher === undefined || typeof matcher === 'string', 'CODEX_MATCHER_INVALID');
  // The catalog omits raw previews and extensions. Mask decoded matcher text
  // too, including the copy returned to us on toggle. Identity uses the slot.
  return matcher
    ?.replace(/(\b(?:[\w-]{1,64}[_-])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|authorization|credential)[\w-]*["']?\s*(?::|=|\\u003d)\s*)(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\r\n,;]+)/gi, '$1<redacted>')
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1<redacted>');
}
