import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useUIState } from '../../../contexts/UIStateContext';
import styles from './style.module.less';

const actions = ['preconnect', 'release_thread'] as const;
type Action = typeof actions[number];

export default function CodexThreadActions() {
  const { t } = useTranslation();
  const { addToast } = useUIState();
  const [pending, setPending] = useState<Action>();
  const owner = useRef<number | undefined>(undefined);

  // Settings unmounts on binding changes. A closed card must not toast in another view.
  useEffect(() => () => {
    owner.current = undefined;
  }, []);

  const run = async (action: Action) => {
    const binding = window.__ccguiBinding;
    if (binding === undefined || owner.current !== undefined) return;
    owner.current = binding;
    setPending(action);
    const ok = await window.__ccguiRequest?.(`codex_${action}:{}`).catch(() => false);
    if (owner.current !== binding || window.__ccguiBinding !== binding) return;
    owner.current = undefined;
    setPending(undefined);
    addToast(ok ? t(`chat.codex_${action}_done`) : t('chat.codexThreadFailed'), ok ? 'success' : 'error');
  };

  return <div className={styles.cliLinks}>
    {actions.map(action => (
      <button key={action} type="button" className={styles.linkBtn} disabled={!!pending} onClick={() => run(action)}>
        {pending === action && <span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />}
        {t(`chat.codex_${action}`)}
      </button>
    ))}
  </div>;
}
