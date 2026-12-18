import { isDeepStrictEqual } from 'util';
import { isRecord } from '../fileUndoPlan';
import { check, commandLabel, matcher, parseObject, type Entry, type Fields } from './declarations';

type EventState = { groups: unknown[]; disabled: Set<string> };
type States = Map<string, EventState>;

function key(event: string, group: number, slot?: number) {
  return event + '/' + group + (slot === undefined ? '' : '/hooks/' + slot);
}

function entries(event: string, { groups, disabled }: EventState): Entry[] {
  check(/^[A-Za-z][A-Za-z0-9_]{0,100}$/.test(event) && !(event in Object.prototype), 'HOOK_ENTRY_NOT_OBJECT');
  const result: Entry[] = [];
  for (const [i, group] of groups.entries()) {
    check(isRecord(group), 'HOOK_ENTRY_NOT_OBJECT');
    const nested = group.hooks !== undefined;
    const handlers: unknown = nested ? group.hooks : [group];
    check(Array.isArray(handlers) && handlers.length > 0, 'HOOK_ENTRY_NOT_OBJECT');
    for (const [j, handler] of handlers.entries()) {
      check(isRecord(handler), 'HOOK_ENTRY_NOT_OBJECT');
      const managedKey = key(event, i, nested ? j : undefined);
      result.push({ managedKey, event, matcher: matcher(group), command: commandLabel(handler),
        enabled: !disabled.has(managedKey) });
    }
  }
  return result;
}

// Keep original group and slot indices private while any sibling is disabled.
// Rebuild only the affected event. This also retains matcherless wrappers,
// nested custom fields, and any mixture of bare and wrapped handlers.
function visible(event: string, { groups, disabled }: EventState): unknown[] {
  const output: unknown[] = [];
  for (const [i, group] of groups.entries()) {
    check(isRecord(group), 'HOOK_ENTRY_NOT_OBJECT');
    if (Array.isArray(group.hooks)) {
      const hooks = group.hooks.filter((_v, j) => !disabled.has(key(event, i, j)));
      if (hooks.length) output.push({ ...group, hooks });
    } else if (!disabled.has(key(event, i))) output.push(group);
  }
  return output;
}

export function disabledEvents(text?: string) {
  const states: States = new Map();
  if (text === undefined) return states;
  const { value } = parseObject(text);
  check(value.schemaVersion === 1 && isRecord(value.events), 'HOOK_STATE_WRITE_FAILED');
  for (const [event, data] of Object.entries(value.events)) {
    check(isRecord(data) && Array.isArray(data.groups) && Array.isArray(data.disabled)
      && data.disabled.every(id => typeof id === 'string'), 'HOOK_STATE_WRITE_FAILED');
    const state = { groups: data.groups, disabled: new Set<string>(data.disabled) };
    const known = new Set(entries(event, state).map(item => item.managedKey));
    check([...state.disabled].every(id => known.has(id)), 'HOOK_STATE_WRITE_FAILED');
    states.set(event, state);
  }
  return states;
}

function active(hooks: Fields, event: string) {
  const groups = hooks[event] === undefined ? [] : hooks[event];
  check(Array.isArray(groups), 'HOOK_ENTRY_NOT_OBJECT');
  return groups;
}

export function claudeEntries(hooks: Fields, states: States) {
  const result: Entry[] = [];
  for (const [event, groups] of Object.entries(hooks)) {
    check(Array.isArray(groups), 'HOOK_ENTRY_NOT_OBJECT');
    if (!states.has(event)) result.push(...entries(event, { groups, disabled: new Set() }));
  }
  for (const [event, state] of states) {
    const matching = isDeepStrictEqual(active(hooks, event), visible(event, state));
    // A missing or externally changed declaration must not be represented as enabled.
    result.push(...entries(event, state).filter(entry => matching || !entry.enabled));
  }
  return result;
}

export function verifyManagedEvents(hooks: Fields, states: States) {
  for (const [event, state] of states) {
    check(isDeepStrictEqual(active(hooks, event), visible(event, state)), 'HOOK_RESTORE_CONFLICT');
  }
}

export function changeClaude(hooks: Fields, states: States, item: Entry) {
  const { event, managedKey, enabled } = item;
  const current = active(hooks, event);
  const state = states.get(event) ?? {groups: current, disabled: new Set<string>()};
  const before = visible(event, state);
  if (enabled) state.disabled.add(managedKey);
  else check(state.disabled.delete(managedKey), 'HOOK_NOT_DISABLED');
  const next = visible(event, state);
  const restored = !enabled && isDeepStrictEqual(current, next);
  check(restored || isDeepStrictEqual(current, before), 'HOOK_RESTORE_CONFLICT');
  if (state.disabled.size) states.set(event, state);
  else states.delete(event);

  const updated = { ...hooks, [event]: next };
  const events = Object.fromEntries([...states].map(([name, entry]) =>
    [name, { groups: entry.groups, disabled: [...entry.disabled] }]));
  return { updated, restored, state: JSON.stringify({ schemaVersion: 1, events }) };
}
