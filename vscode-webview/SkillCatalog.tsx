import { useMemo, useState } from 'react';
import { useCodexSkills } from '../webview/src/contexts/CodexSkillsContext';
import { SkillToolbar } from '../webview/src/components/skills/SkillToolbar';
import { SkillList } from '../webview/src/components/skills/SkillList';
import { SkillHelpDialog } from '../webview/src/components/skills/SkillHelpDialog';
import { useFilteredSkills } from '../webview/src/components/skills/useFilteredSkills';
import type { Skill, SkillEnabledFilter, SkillFilter, SkillScope, SkillsMap } from '../webview/src/types/skill';
import styles from '../webview/src/components/settings/shared/grouped-list.module.less';
import { browseActions, CatalogDraft, Feedback, useLabels, type Library } from './CatalogEditor';
import { useEcosystem, type Row } from './useEcosystem';

const toScope = (scope: SkillScope) => scope === 'repo' || scope === 'local' ? 'project' : 'global';

function projectSkills(rows: Row[], codex: boolean) {
  const byId = new Map<string, Row>();
  const skills: Record<SkillScope, SkillsMap> = { user: {}, repo: {}, local: {}, global: {} };
  for (const row of rows) {
    const scope = row.scope === 'project' ? (codex ? 'repo' : 'local') : (codex ? 'user' : 'global');
    const id = scope + ':' + row.id;
    byId.set(id, row);
    skills[scope][id] = {
      id, scope, name: row.nativeName || row.name, enabled: row.enabled === true, type: 'file',
      path: row.skillPath ?? '', description: row.description || row.body?.match(/^description:\s*(.+)$/m)?.[1],
    };
  }
  return { byId, skills };
}

export function SkillCatalog({ currentProvider }: { currentProvider: string }) {
  const [engine, setEngine] = useState(currentProvider === 'codex' ? 'codex' : 'claude');
  const props = { engine, switchEngine: () => setEngine(engine === 'codex' ? 'claude' : 'codex') };
  return currentProvider === 'codex' && engine === 'codex'
    ? <NativeSkills {...props} /> : <Skills key={engine} {...props} />;
}

type Props = { engine: string; switchEngine: () => void };

function NativeSkills(props: Props) {
  const native = useCodexSkills();
  return <Skills {...props} native={native} />;
}

function CopySkill({ row, lib }: { row: Row; lib: Library }) {
  const [copied, setCopied] = useState(false);
  const l = useLabels();
  return <button type="button" disabled={lib.busy || !lib.versionFor(row.scope)} onClick={async () => {
    try {
      await navigator.clipboard.writeText(row.body ?? '');
      setCopied(true);
    } catch { lib.setError('copy'); }
  }}><span aria-hidden="true" className="codicon codicon-copy" />{copied ? l('copied', '已复制', 'Copied') : l('copy', '复制', 'Copy')}</button>;
}

function Skills({ engine, switchEngine, native }: Props & { native?: ReturnType<typeof useCodexSkills> }) {
  const lib = useEcosystem('skills', engine, 'global', true, native);
  const l = useLabels();
  const [filter, setFilter] = useState<SkillFilter>('all');
  const [state, setState] = useState<SkillEnabledFilter>('all');
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(new Set<string>());
  const [help, setHelp] = useState(false);
  const codex = engine === 'codex';
  const { byId, skills } = useMemo(() => projectSkills(lib.rows, codex), [lib.rows, codex]);
  const { filteredSkills, ...counts } = useFilteredSkills(skills, codex, filter, state, query);

  if (lib.draft) return <CatalogDraft lib={lib} tab="skills" />;
  const target = codex ? 'Claude Code' : 'Codex';
  function accessFor(skill: Skill) {
    const row = byId.get(skill.id);
    const managed = !row || row.toggleable === false;
    return {
      disabled: lib.busy || !lib.versionFor(row?.scope), toggleable: !managed,
      editable: !!row && row.editable !== false, removable: !!row && row.removable !== false,
      hint: managed ? l('nativeSkill', '由 Codex 管理，只读', 'Managed by Codex · read only')
        : l('skillFiles', '删除时仅将 SKILL.md 移入回收站，保留附属文件。', 'Deleting moves only SKILL.md to the trash. Other files are kept.'),
      extraAction: row?.body && <CopySkill row={row} lib={lib} />,
    };
  }
  return <div className={'skills-settings-section ' + styles.panel}>
    <SkillToolbar {...counts} isCodex={codex} currentFilter={filter} enabledFilter={state}
      searchQuery={query} loading={lib.busy} onFilterChange={setFilter} onEnabledFilterChange={setState}
      onSearchChange={setQuery} onShowHelp={() => setHelp(true)} onRefresh={() => lib.request('list')}
      canImport={scope => !lib.busy && !!lib.versionFor(toScope(scope))}
      onImport={scope => lib.setDraft({ name: '', body: '', scope: toScope(scope) })}
      extraActions={[...browseActions('skills', lib, l), {
        icon: <span aria-hidden="true" className="codicon codicon-arrow-swap" />, disabled: lib.busy,
        label: l('changeEngine', '切换到', 'Switch to') + ' ' + target, run: switchEngine,
      }]} />
    <Feedback lib={lib} />
    <SkillList key={JSON.stringify([filter, state, query])} skills={filteredSkills}
      filtered={!!query || state !== 'all' || filter !== 'all'} loading={lib.busy}
      onReset={() => { setFilter('all'); setState('all'); setQuery(''); }}
      expandedSkills={expanded} togglingSkills={new Set()} accessFor={accessFor}
      onToggleExpand={id => setExpanded(prev => new Set(prev.has(id) ? [] : [id]))}
      onToggle={skill => {
        const row = byId.get(skill.id);
        if (row) lib.request('toggle', { id: row.id, enabled: !row.enabled }, row.scope);
      }}
      onOpen={skill => {
        const row = byId.get(skill.id);
        if (row) lib.setDraft({ name: row.name, id: row.id, body: row.body ?? '', scope: row.scope });
      }}
      onDelete={skill => {
        const row = byId.get(skill.id);
        if (row) lib.request('delete', { id: row.id }, row.scope);
      }} />
    {help && <SkillHelpDialog currentProvider={engine} onClose={() => setHelp(false)} />}
  </div>;
}
