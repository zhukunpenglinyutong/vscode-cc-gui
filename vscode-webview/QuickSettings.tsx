import { useEffect, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfigSwitchOption } from '../webview/src/components/ChatInputBox/selectors/ConfigSwitchOption';
import { AgentMenuItem } from '../webview/src/components/ChatInputBox/selectors/AgentMenuItem';
import { CREATE_NEW_AGENT_ID, EMPTY_STATE_ID, type AgentItem } from '../webview/src/components/ChatInputBox/providers/agentProvider';
import { useBasicSettings } from './useBasicSettings';
import { useEcosystem } from './useEcosystem';

export function StreamingOption(props: ComponentProps<typeof ConfigSwitchOption>) {
  const { t } = useTranslation();
  const { values, busy, error, send } = useBasicSettings();
  useEffect(() => {
    if (error) window.addToast?.(t('chatPreferences.retry'), 'error');
  }, [error, t]);
  return <ConfigSwitchOption {...props} value={values?.streamingEnabled ?? props.value}
    disabled={!!busy || !!error || !values} title={error ? t('chatPreferences.retry') : undefined}
    onChange={enabled => send('streamingEnabled', enabled)} />;
}

export function PromptMenuItem(props: ComponentProps<typeof AgentMenuItem>) {
  const { t } = useTranslation();
  const { rows, busy, error } = useEcosystem('agents', 'claude', 'global', props.active);
  const agents: AgentItem[] = error ? [] : rows.map(row => ({ id: row.id, name: row.name, prompt: row.body }));
  if (!agents.length) agents.push({
    id: EMPTY_STATE_ID, name: t(error ? 'settings.agent.loadFailed' : 'settings.agent.noAgentsDropdown'),
  });
  agents.push({ id: CREATE_NEW_AGENT_ID, name: t('settings.agent.createAgent') });
  return <AgentMenuItem {...props} agents={agents} loading={busy} />;
}
