import { getStaticTOMLValue, parseTOML, traverseNodes, type AST } from 'toml-eslint-parser';
import { isDeepStrictEqual } from 'util';
import { isRecord } from '../fileUndoPlan';
import { check, commandLabel, HookError, matcher, type Fields, type Entry } from './declarations';

const events = new Set(['PreToolUse', 'PermissionRequest', 'PostToolUse', 'PreCompact', 'PostCompact',
  'SessionStart', 'SessionEnd', 'UserPromptSubmit', 'SubagentStart', 'SubagentStop', 'Stop', 'Interrupt']);

function parse(content: string) {
  try {
    const ast = parseTOML(content, { tomlVersion: '1.0' });
    // Reject inherited properties before the converter builds plain objects.
    traverseNodes(ast, {
      enterNode(node) {
        if (node.type === 'TOMLKey') check(!getStaticTOMLValue(node).some(key => key in Object.prototype), 'INVALID_TOML');
      },
      leaveNode() {},
    });
    const value = getStaticTOMLValue(ast);
    const hooks: unknown = value.hooks ?? {};
    check(isRecord(hooks), 'CODEX_HOOKS_NOT_TABLE');
    const { state = {}, ...declarations } = hooks;
    check(isRecord(state), 'CODEX_ENABLED_INVALID');
    const features: unknown = value.features;
    const feature = isRecord(features) ? features.hooks ?? features.codex_hooks : undefined;
    return { nodes: ast.body[0].body, hooks: declarations, state, feature };
  } catch {
    throw new HookError('INVALID_TOML');
  }
}

type Top = AST.TOMLTable | AST.TOMLKeyValue;
function isDeclaration(node: Top) {
  const [root, kind] = getStaticTOMLValue(node.key);
  return root === 'hooks' && kind !== 'state';
}

// Edit isolated declaration tables only. Appending a root field in an editor
// fragment must not accidentally make it part of an unrelated config table.
export function tomlDocument(content: string) {
  const { nodes, hooks, state, feature } = parse(content);
  const declarations = nodes.filter(isDeclaration);
  const editable = declarations.every(n => n.type === 'TOMLTable'
    && getStaticTOMLValue(n.key).length >= 2);
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const editor = declarations.map(n => content.slice(...n.range)).join(newline);
  function merge(draft: string) {
    const next = parse(draft);
    check(editable && next.nodes.every(n => n.type === 'TOMLTable' && isDeclaration(n)
      && getStaticTOMLValue(n.key).length >= 2), 'CODEX_HOOK_FILE_FIELDS_INVALID');
    let result = content;
    for (const node of declarations.slice().reverse()) {
      result = result.slice(0, node.range[0]) + result.slice(node.range[1]);
    }
    result += newline + draft + newline;
    const merged = parse(result);
    check(isDeepStrictEqual(merged.hooks, next.hooks) && isDeepStrictEqual(state, merged.state), 'INVALID_TOML');
    return result;
  }
  return { editor, hooks, merge, state, feature, editable, restore: merge, backup: editor };
}

function preference(state: Fields, key: string): boolean | undefined {
  const entry = state[key];
  if (entry === undefined) return;
  check(isRecord(entry) && (entry.enabled === undefined || typeof entry.enabled === 'boolean'), 'CODEX_ENABLED_INVALID');
  return entry.enabled;
}

export function codexEntries(hooks: Fields, location: string, state: Fields): Entry[] {
  const result: Entry[] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    check(events.has(event), 'CODEX_EVENT_UNSUPPORTED');
    check(Array.isArray(groups), 'CODEX_HOOK_EVENT_NOT_ARRAY');
    const label = event.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
    for (const [i, group] of groups.entries()) {
      check(isRecord(group) && Array.isArray(group.hooks), 'CODEX_COMMANDS_INVALID');
      for (const [j, handler] of group.hooks.entries()) {
        check(isRecord(handler) && (handler.type === 'command' || handler.type === 'mcp_tool'), 'CODEX_HANDLER_UNSUPPORTED');
        const managedKey = location + ':' + label + ':' + i + ':' + j;
        result.push({ managedKey, event, matcher: matcher(group), command: commandLabel(handler),
          enabled: preference(state, managedKey) ?? true });
      }
    }
  }
  return result;
}

export function changePreference(content: string, key: string, enabled: boolean) {
  const { nodes, state } = parse(content);
  const current = preference(state, key);
  const table = nodes.find((node): node is AST.TOMLTable => node.type === 'TOMLTable'
    && isDeepStrictEqual(getStaticTOMLValue(node.key), ['hooks', 'state', key]));
  const field = table?.body.find(node => isDeepStrictEqual(getStaticTOMLValue(node.key), ['enabled']));
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  let next: string;
  if (field) {
    const [start, end] = field.value.range;
    next = content.slice(0, start) + String(enabled) + content.slice(end);
  } else {
    check(current === undefined, 'CODEX_STATE_INLINE_UNSUPPORTED');
    const addition = 'enabled = ' + enabled + newline;
    if (table) {
      const end = content.indexOf('\n', table.range[1]);
      next = end < 0 ? content + newline + addition : content.slice(0, end + 1) + addition + content.slice(end + 1);
    } else {
      next = content + newline + '[hooks.state.' + JSON.stringify(key) + ']' + newline + addition;
    }
  }
  check(preference(parse(next).state, key) === enabled, 'CODEX_STATE_INLINE_UNSUPPORTED');
  return next;
}
