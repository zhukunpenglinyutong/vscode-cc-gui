import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import type { SubagentHistoryResponse } from '../../types';

interface SubagentProcessErrorProps {
  history?: SubagentHistoryResponse;
}

const SubagentProcessError = memo(function SubagentProcessError({
  history,
}: SubagentProcessErrorProps) {
  const { t } = useTranslation();
  // Codex and Gemini pending snapshots carry transient "not found yet" text
  // with a running status; those stay hidden. Claude lookup failures
  // ("Subagent log not found") remain visible even while status is running.
  if (!history?.error || (history.status !== 'error' && (history.provider === 'codex' || history.provider === 'gemini'))) {
    return null;
  }
  let error = history.error;
  if (history.provider === 'gemini') {
    if (error === 'gemini_history_unverified') error = t('subagent.process.unverified');
    if (error === 'gemini_child_stopped') error = t('subagent.process.stopped');
  }
  return <div className="subagent-error">{error}</div>;
});

export default SubagentProcessError;
