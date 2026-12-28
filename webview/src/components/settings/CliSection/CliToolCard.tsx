import { useId, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  type CliToolDefinition,
  type CliToolId,
  type CliToolStatus,
} from '../../../types/cliTool';
import { CliCardDetails } from './CliCardMeta';
import { CliUpdateControl } from '../../CliUpdate';
import CliToolMain from './CliToolMain';
import CliToolActions from './CliToolActions';
import styles from './style.module.less';

interface CliToolCardProps {
  tool: CliToolDefinition;
  status?: CliToolStatus;
  allowUpdate?: boolean;
  onOpenInstall: (id: CliToolId) => void;
  onOpenDocs: (url: string) => void;
  /** Hidden from the provider switcher dropdown */
  switcherHidden: boolean;
  onToggleSwitcherVisibility: (id: CliToolId, hidden: boolean) => void;
  /** Always-visible content under the row, e.g. the DSH host connection. */
  subRow?: ReactNode;
  /** Extra content inside the expanded details, e.g. a per-tool setting. */
  extraDetails?: ReactNode;
}

/** One CLI tool row inside a grouped list; clicking the row reveals its details. */
const CliToolCard = ({
  tool,
  status,
  allowUpdate = true,
  onOpenInstall,
  onOpenDocs,
  switcherHidden,
  onToggleSwitcherVisibility,
  subRow,
  extraDetails,
}: CliToolCardProps) => {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const installed = status?.installed === true;
  const issue = tool.id === 'codex' ? status?.error : undefined;
  const path = installed || issue === 'failed' ? status?.path : undefined;
  const description = t(tool.descriptionKey);
  const warning = issue === 'old' ? t('settings.cli.tools.codex.old', { version: status?.minimumVersion })
    : issue === 'failed' ? t('settings.cli.tools.codex.failed') : undefined;

  return (
    <div
      className={`${styles.cliItem} ${installed ? '' : styles.missing} ${switcherHidden ? styles.switcherHidden : ''}`}
    >
      <div className={styles.cliRow}>
        <CliToolMain
          tool={tool}
          installed={installed}
          version={installed ? status?.version : undefined}
          path={path}
          name={t(tool.nameKey)}
          description={description}
          expanded={expanded}
          detailsId={detailsId}
          onToggle={() => setExpanded((prev) => !prev)}
        />
        <CliToolActions
          tool={tool}
          installed={installed}
          switcherHidden={switcherHidden}
          onToggleSwitcherVisibility={onToggleSwitcherVisibility}
          onOpenInstall={onOpenInstall}
        />
      </div>
      {warning && <div className={styles.cliDetails} role="status">
        <p className={styles.cliDetailsText}><span className="codicon codicon-warning" aria-hidden="true" /> {warning}</p>
      </div>}
      <CliCardDetails id={detailsId} expanded={expanded} description={description} path={path}>
        {extraDetails}
        {installed && allowUpdate && <CliUpdateControl key={status?.version} tool={tool} />}
        <div className={styles.cliLinks}>
          {installed ? (
            <button type="button" className={styles.linkBtn} onClick={() => onOpenInstall(tool.id)}>
              <span className="codicon codicon-book" aria-hidden="true" />
              {t('settings.cli.howToInstall')}
            </button>
          ) : null}
          <button type="button" className={styles.linkBtn} onClick={() => onOpenDocs(tool.docsUrl)}>
            <span className="codicon codicon-link-external" aria-hidden="true" />
            {t('settings.cli.installDialog.openDocs')}
          </button>
        </div>
      </CliCardDetails>
      {subRow}
    </div>
  );
};

export default CliToolCard;
