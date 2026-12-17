import { lazy, Suspense, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';

const sections = {
  providers: { title: 'settings.providers', Component: lazy(() => import('../settings/BackupSection')) },
  hooks: { title: 'settings.hooks.title', Component: lazy(() => import('../settings/HooksSection')) },
  usage: { title: 'settings.usage', Component: lazy(() => import('../UsageStatistics/UsageStatistics')) },
};
export type Section = keyof typeof sections;

export function SettingsLinks({ select }: { select: (name: Section) => void }) {
  const { t } = useTranslation();
  const names: Section[] = ['providers', 'hooks', 'usage'];
  return <nav className="ccgui-settings-links">
    {names.map(name => <button key={name} onClick={() => select(name)}>
      {t(sections[name].title)} <span className="codicon codicon-chevron-right" aria-hidden />
    </button>)}
  </nav>;
}

export function LocalSettings({ section, close, back }: { section: Section; close: () => void; back: () => void }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
    window.addEventListener('ccgui-binding', close);
    return () => window.removeEventListener('ccgui-binding', close);
  }, [close]);
  const { title, Component } = sections[section];
  return createPortal(<dialog ref={dialog} className="ccgui-settings-page" aria-label={t(title)}
    onCancel={event => {
      if (dialog.current?.querySelector('[role="dialog"]')) event.preventDefault();
    }}
    onClose={event => { if (event.target === dialog.current) close(); }}>
    <header>
      <button className="icon-button" onClick={back} aria-label={t('common.back')}>
        <span className="codicon codicon-arrow-left" />
      </button>
      <strong>{t(title)}</strong>
      {section === 'usage' && <div id="usage-actions" />}
      <button className="icon-button" onClick={close} aria-label={t('common.close')}>
        <span className="codicon codicon-close" />
      </button>
    </header>
    <div className={'ccgui-section ' + section}>
      <Suspense fallback={null}><Component /></Suspense>
    </div>
  </dialog>, document.body);
}
