import { isDeepStrictEqual } from 'util';
import { readSnapshot, type ConfigSnapshot } from '../configTransaction';
import { changeClaude, claudeEntries, disabledEvents, verifyManagedEvents } from './claude';
import { changePreference, codexEntries, tomlDocument } from './codex';
import { check, digest, issue, jsonDocument, type Entry, type Fields, type Source } from './declarations';
import { checkSize, HookFiles, revision, type Backup } from './storage';

function document(source: Source, content: string) {
  checkSize(content);
  return source.format === 'config-toml' ? tomlDocument(content)
    : { ...jsonDocument(content, source.format), editable: true, feature: undefined };
}

function identity(source: Source, entry: Entry) {
  return digest(JSON.stringify([source.location, entry.managedKey]));
}

function unchanged(before: ConfigSnapshot) {
  return { before, content: before.content };
}

export class HookStore {
  constructor(private readonly files: HookFiles) {}

  private inspect(source: Source) {
    const snapshot = this.files.read(source);
    check(snapshot.content !== undefined, 'HOOK_SOURCE_UNAVAILABLE');
    const doc = document(source, snapshot.content);
    const readOnly = !doc.editable || !this.files.writable(snapshot);
    if (source.provider === 'claude') {
      const state = this.files.state(source.location);
      const rows = claudeEntries(doc.hooks, disabledEvents(state.content));
      return { source, snapshot, doc, readOnly, rows, state, canToggle: !readOnly, issues: [] };
    }
    const user = this.files.list.find(s => s.scope === 'GLOBAL' && s.format === 'config-toml');
    check(user, 'INVALID_HOOK_PATH');
    const state = user === source ? snapshot : this.files.read(user);
    const preferences = tomlDocument(state.content ?? '');
    const rows = codexEntries(doc.hooks, source.location, preferences.state);
    const issues = (doc.feature ?? preferences.feature) === false ? ['CODEX_HOOKS_FEATURE_DISABLED'] : [];
    return { source, snapshot, doc, state, rows, readOnly,
      canToggle: !readOnly && this.files.writable(state), issues };
  }

  private describe(source: Source) {
    try {
      const { snapshot, state, readOnly, canToggle, rows, issues } = this.inspect(source);
      return { readOnly, rows, canToggle, validationIssues: issues, exists: true,
        revision: revision(snapshot), nativeStateRevision: revision(state) };
    } catch (error) {
      const code = issue(error);
      let rows: Entry[] = [];
      if (source.provider === 'claude') {
        try {
          rows = claudeEntries({}, disabledEvents(this.files.state(source.location).content)).filter(i => !i.enabled);
        } catch {
          // Missing or damaged private state must not allow a write.
        }
      }
      return { readOnly: true, canToggle: false, rows, revision: '', nativeStateRevision: '',
        exists: code !== 'HOOK_SOURCE_UNAVAILABLE', validationIssues: [code] };
    }
  }

  catalog() {
    const results = this.files.list.map(source => ({ source, ...this.describe(source) }));
    const items = results.flatMap(({ source, revision, nativeStateRevision, canToggle, rows, readOnly, validationIssues }) =>
      rows.map(entry => ({
        ...entry, sourceId: identity(source, entry), provider: source.provider, scope: source.scope, format: source.format,
        rawLocation: source.location, schemaVersion: 1, revision, nativeStateRevision, extensions: {}, validationIssues,
        toggleMode: source.provider === 'claude' ? 'ccgui-managed' : 'native', editSupported: !readOnly,
        toggleSupported: canToggle && source.provider === 'codex', managedToggleSupported: canToggle && source.provider === 'claude',
      })));
    const sources = results.map(({ source, revision, readOnly, exists, validationIssues }) =>
      ({ ...source, revision, readOnly, exists, validationIssues }));
    return { items, sources, schemaVersion: 1, readOnly: false, capabilities: [] };
  }

  open(location: unknown) {
    const source = this.files.target(location);
    const { snapshot, doc } = this.inspect(source);
    check(doc.editable, 'INVALID_HOOK_PATH');
    return { location, content: doc.editor, revision: revision(snapshot),
      backupDirectory: this.files.directory(source.location) };
  }

  private current(data: Fields) {
    const source = this.files.target(data.location);
    const info = this.inspect(source);
    check(!info.readOnly, 'HOOK_FILE_LOCKED');
    check(data.expectedRevision === revision(info.snapshot), 'HOOK_REVISION_CONFLICT');
    return info;
  }

  private toggle(data: Fields) {
    const { source, snapshot, rows, state, canToggle } = this.current(data);
    check(canToggle && revision(state) === data.nativeStateRevision, 'HOOK_REVISION_CONFLICT');
    const item = rows.find(entry => identity(source, entry) === data.sourceId);
    check(item && item.managedKey === data.managedKey && item.event === data.event && item.matcher === data.matcher
      && data.provider === source.provider && data.scope === source.scope && data.format === source.format
      && data.enabled === !item.enabled, 'HOOK_NOT_FOUND');
    if (source.provider === 'codex') {
      const content = changePreference(state.content ?? '', item.managedKey, !item.enabled);
      return { target: state.path, commit: () => {
        const preference = JSON.stringify({ key: item.managedKey, enabled: item.enabled });
        this.files.commit(state, content, preference, state === snapshot ? [] : [unchanged(snapshot)]);
        return { result: { location: source.location, sourceId: data.sourceId, enabled: !item.enabled } };
      } };
    }
    const json = jsonDocument(snapshot.content ?? '', source.format);
    const change = changeClaude(json.hooks, disabledEvents(state.content), item);
    const content = change.restored ? snapshot.content ?? '' : json.replace(JSON.stringify(change.updated));
    check(Buffer.byteLength(change.state) <= 1024 * 1024, 'HOOK_STATE_WRITE_FAILED');
    return { target: source.location, commit: () => {
      this.files.commit(snapshot, content, json.editor, [{ before: state, content: change.state }]);
      return { result: { location: source.location, sourceId: data.sourceId, enabled: !item.enabled } };
    } };
  }

  private edit(event: string, data: Fields, last?: Backup) {
    const { source, snapshot, doc, state } = this.current(data);
    const draft = event === 'restore_hook_source'
      ? this.files.restore(source, last, data.backupPath, revision(snapshot)) : data.content;
    check(typeof draft === 'string');
    checkSize(draft);
    const content = doc.merge(draft);
    const next = document(source, content);
    if (source.provider === 'claude') {
      const disabled = disabledEvents(state.content);
      verifyManagedEvents(next.hooks, disabled);
      claudeEntries(next.hooks, disabled);
    } else {
      codexEntries(next.hooks, source.location, tomlDocument(state.content ?? '').state);
    }
    check(!isDeepStrictEqual(next.hooks, doc.hooks) || next.editor !== doc.editor, 'INVALID_REQUEST');
    return { target: source.location, commit: () => {
      const created = this.files.commit(snapshot, content, doc.editor, state === snapshot ? [] : [unchanged(state)]);
      const written = readSnapshot(source.location);
      check(written.content === content, 'HOOK_REVISION_CONFLICT');
      const after = revision(written);
      const backup = created && { ...created, after };
      return { result: { location: source.location, content: next.editor, revision: after, backupPath: backup?.path }, backup };
    } };
  }

  plan(event: string, data: Fields, backup?: Backup) {
    return event === 'toggle_hook' ? this.toggle(data) : this.edit(event, data, backup);
  }
}
