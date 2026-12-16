import { useEffect, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCountdown } from '../utils/helpers';
import { useDialogSubmission, type DialogDecision } from '../hooks/useDialogSubmission';
import { DEFAULT_PERMISSION_DIALOG_TIMEOUT_SECONDS } from '../utils/permissionDialogTimeout';
import MarkdownBlock from './MarkdownBlock';
import { useDialogResize } from '../hooks/useDialogResize';
import { isEditableEventTarget } from '../utils/isEditableEventTarget';
import { readDialogDraft, writeDialogDraft } from '../utils/dialogStateStorage';
import './PlanApprovalDialog.css';

export interface AllowedPrompt {
  tool: string;
  prompt: string;
}

export interface PlanApprovalRequest {
  requestId: string;
  toolName: string;
  plan?: string;
  allowedPrompts?: AllowedPrompt[];
  timestamp?: string;
  deadlineMs?: number;
  dialogToken?: string;
}

interface PlanApprovalDialogProps {
  isOpen: boolean;
  request: PlanApprovalRequest | null;
  onApprove: (requestId: string, targetMode: string) => DialogDecision;
  onReject: (requestId: string) => DialogDecision;
  timeoutSeconds?: number;
}
interface PlanApprovalDraft {
  deadlineMs?: number;
  dialogToken?: string;
  selectedMode?: string;
  isCollapsed?: boolean;
}

// Execution modes available after plan approval
const EXECUTION_MODES = [
  { id: 'default', labelKey: 'modes.default.label', descriptionKey: 'modes.default.description' },
  { id: 'acceptEdits', labelKey: 'modes.acceptEdits.label', descriptionKey: 'modes.acceptEdits.description' },
  { id: 'auto', labelKey: 'modes.auto.label', descriptionKey: 'modes.auto.description' },
  { id: 'bypassPermissions', labelKey: 'modes.bypassPermissions.label', descriptionKey: 'modes.bypassPermissions.description' },
];

const PlanApprovalDialog = ({
  isOpen,
  request,
  onApprove,
  onReject,
  timeoutSeconds = DEFAULT_PERMISSION_DIALOG_TIMEOUT_SECONDS,
}: PlanApprovalDialogProps) => {
  const { t } = useTranslation();
  const [selectedMode, setSelectedMode] = useState('default');
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [hydratedRequestKey, setHydratedRequestKey] = useState<string | null>(null);
  const { dialogRef, dialogHeight, setDialogHeight, handleResizeStart } = useDialogResize({ minHeight: 200 });

  const { remainingSeconds, isTimeWarning, submit, waiting } = useDialogSubmission({
    kind: 'planApproval', id: request?.requestId, dialogToken: request?.dialogToken,
    isOpen, timeoutSeconds, deadlineMs: request?.deadlineMs, onTimeout: onReject,
  });

  const handleApprove = useCallback(() => {
    if (request) submit(() => onApprove(request.requestId, selectedMode));
  }, [request, selectedMode, submit, onApprove]);

  const handleReject = useCallback(() => {
    if (request) submit(() => onReject(request.requestId));
  }, [request, submit, onReject]);

  useEffect(() => {
    if (!isOpen || !request) {
      setHydratedRequestKey(null);
      return;
    }
    const draft = readDialogDraft<PlanApprovalDraft>('planApproval', request.requestId, request.deadlineMs, request.dialogToken);
    const restoredMode = draft?.selectedMode;
    const selectedModeIsValid = EXECUTION_MODES.some((mode) => mode.id === restoredMode);
    setSelectedMode(selectedModeIsValid && typeof restoredMode === 'string' ? restoredMode : 'default');
    setIsCollapsed(draft?.isCollapsed === true);
    setDialogHeight(null);
    setHydratedRequestKey(request.dialogToken ?? request.requestId);
  }, [isOpen, request?.requestId, request?.dialogToken, request?.deadlineMs, setDialogHeight]);

  useEffect(() => {
    const requestId = request?.requestId;
    const deadlineMs = request?.deadlineMs;
    if (!isOpen || requestId === undefined || hydratedRequestKey !== (request?.dialogToken ?? requestId)) {
      return;
    }
    writeDialogDraft('planApproval', requestId, {
      deadlineMs,
      dialogToken: request?.dialogToken,
      selectedMode,
      isCollapsed,
    });
  }, [hydratedRequestKey, isCollapsed, isOpen, request?.requestId, request?.dialogToken, request?.deadlineMs, selectedMode]);

  // Keyboard event handling
  useEffect(() => {
    if (isOpen && request) {
      const handleKeyDown = (e: KeyboardEvent) => {
        if (isEditableEventTarget(e.target)) {
          return;
        }

        if (e.key === 'Escape') {
          handleReject();
        } else if (e.key === 'Enter') {
          handleApprove();
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    }
  }, [isOpen, request, handleApprove, handleReject]);

  if (!isOpen || !request) {
    return null;
  }

  const handleModeChange = (modeId: string) => {
    setSelectedMode(modeId);
  };

  // Render collapsed mode
  if (isCollapsed) {
    return (
      <div aria-busy={waiting} className="permission-dialog-overlay collapsed-mode">
        <div inert={waiting} className="plan-approval-dialog-collapsed">
          <div className="collapsed-header">
            <span className="collapsed-title">
              {t('planApproval.title', '计划已准备就绪')}
            </span>
            <span className={`countdown-timer ${isTimeWarning ? 'warning' : ''}`}>
              <span className="codicon codicon-clock" />
              <span className="countdown-time">{formatCountdown(remainingSeconds)}</span>
            </span>
          </div>
          <button
            className="expand-button"
            onClick={() => setIsCollapsed(false)}
            title={t('common.expand', '展开')}
          >
            <span className="codicon codicon-chevron-up" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div aria-busy={waiting} className={`permission-dialog-overlay ${isTimeWarning ? 'warning-mode' : ''}`}>
      <div
        inert={waiting}
        ref={dialogRef}
        className="plan-approval-dialog"
        style={dialogHeight ? { height: dialogHeight, maxHeight: '90vh' } : undefined}
      >
        {/* Resize handle at the top edge */}
        <div className="plan-approval-resize-handle" onPointerDown={handleResizeStart} />
        {/* Timeout warning notice */}
        {isTimeWarning && (
          <div className="timeout-warning-banner">
            <span className="codicon codicon-warning" />
            <span>{t('planApproval.timeoutWarning', '请尽快做出选择，对话框将在 {{seconds}} 秒后自动关闭', { seconds: remainingSeconds })}</span>
          </div>
        )}

        {/* Header with collapse button and countdown */}
        <div className="plan-approval-dialog-header">
          <div className="header-left">
            <h3 className="plan-approval-dialog-title">
              {t('planApproval.title', '计划已准备就绪')}
            </h3>
            <p className="plan-approval-dialog-subtitle">
              {t('planApproval.subtitle', 'AI 已完成规划，准备执行。')}
            </p>
          </div>
          <div className="header-right">
            {/* Countdown display */}
            <span className={`countdown-timer ${isTimeWarning ? 'warning' : ''}`}>
              <span className="codicon codicon-clock" />
              <span className="countdown-time">{formatCountdown(remainingSeconds)}</span>
            </span>
            {/* Collapse button */}
            <button
              className="collapse-button"
              onClick={() => setIsCollapsed(true)}
              title={t('common.collapse', '收起')}
            >
              <span className="codicon codicon-chevron-down" />
            </button>
          </div>
        </div>

        {/* Plan content (markdown) */}
        {request.plan && (
          <div className="plan-approval-content">
            <MarkdownBlock content={request.plan} isStreaming={false} />
          </div>
        )}

        {/* Execution Mode Selection */}
        <div className="plan-approval-mode-section">
          <h4 className="mode-header">
            {t('planApproval.executionMode', '执行模式')}
          </h4>
          <p className="mode-description">
            {t('planApproval.executionModeDescription', '选择 AI 执行计划的方式：')}
          </p>
          <div className="mode-options">
            {EXECUTION_MODES.map((mode) => (
              <button
                key={mode.id}
                className={`mode-option ${selectedMode === mode.id ? 'selected' : ''}`}
                onClick={() => handleModeChange(mode.id)}
              >
                <div className="mode-radio">
                  <span className={`codicon codicon-${selectedMode === mode.id ? 'circle-filled' : 'circle-outline'}`} />
                </div>
                <div className="mode-content">
                  <div className="mode-label">{t(mode.labelKey, mode.id)}</div>
                  <div className="mode-option-description">{t(mode.descriptionKey, '')}</div>
                </div>
              </button>
            ))}
          </div>
        </div>

        {/* Actions */}
        <div className="plan-approval-dialog-actions">
          <button
            className="action-button secondary"
            onClick={handleReject}
          >
            {t('planApproval.reject', '拒绝')}
          </button>

          <div className="action-buttons-right">
            <button
              className="action-button primary"
              onClick={handleApprove}
            >
              {t('planApproval.approve', '批准并执行')}
            </button>
          </div>
        </div>

        {/* Keyboard hints */}
        <div className="plan-approval-hints">
          <span className="hint">
            <kbd>Enter</kbd> {t('planApproval.toApprove', '批准')}
          </span>
          <span className="hint">
            <kbd>Esc</kbd> {t('planApproval.toReject', '拒绝')}
          </span>
        </div>
      </div>
    </div>
  );
};

export default PlanApprovalDialog;
