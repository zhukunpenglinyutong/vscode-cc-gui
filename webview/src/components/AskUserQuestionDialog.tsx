import { useEffect, useState, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { formatCountdown } from '../utils/helpers';
import { useDialogSubmission, type DialogDecision } from '../hooks/useDialogSubmission';
import { DEFAULT_PERMISSION_DIALOG_TIMEOUT_SECONDS } from '../utils/permissionDialogTimeout';
import { isEditableEventTarget } from '../utils/isEditableEventTarget';
import { readDialogDraft, writeDialogDraft } from '../utils/dialogStateStorage';
import './AskUserQuestionDialog.css';

// Special marker to identify the "Other" option
const OTHER_OPTION_MARKER = '__OTHER__';

// Maximum length limit for custom input
const MAX_CUSTOM_INPUT_LENGTH = 2000;

export interface QuestionOption {
  label: string;
  description: string;
}

export interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

export interface AskUserQuestionRequest {
  requestId: string;
  toolName: string;
  questions: Question[];
  deadlineMs?: number;
  dialogToken?: string;
}

interface AskUserQuestionDialogProps {
  isOpen: boolean;
  request: AskUserQuestionRequest | null;
  onSubmit: (requestId: string, answers: Record<string, string | string[]>) => DialogDecision;
  onCancel: (requestId: string) => DialogDecision;
  timeoutSeconds?: number;
}
interface AskUserQuestionDraft {
  deadlineMs?: number;
  dialogToken?: string;
  answers?: Record<string, string[]>;
  customInputs?: Record<string, string>;
  currentQuestionIndex?: number;
  isCollapsed?: boolean;
}

const AskUserQuestionDialog = ({
  isOpen,
  request,
  onSubmit,
  onCancel,
  timeoutSeconds = DEFAULT_PERMISSION_DIALOG_TIMEOUT_SECONDS,
}: AskUserQuestionDialogProps) => {
  const { t } = useTranslation();
  const [answers, setAnswers] = useState<Record<string, Set<string>>>({});
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({});
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [hydratedRequestKey, setHydratedRequestKey] = useState<string | null>(null);

  const customInputRef = useRef<HTMLTextAreaElement>(null);
  const { remainingSeconds, isTimeWarning, submit, waiting } = useDialogSubmission({
    kind: 'askUserQuestion', id: request?.requestId, dialogToken: request?.dialogToken,
    isOpen, timeoutSeconds, deadlineMs: request?.deadlineMs, onTimeout: onCancel,
  });
  const normalizedQuestions = request?.questions ?? [];

  const handleCancel = useCallback(() => {
    if (request) submit(() => onCancel(request.requestId));
  }, [request, submit, onCancel]);

  useEffect(() => {
    if (!isOpen || !request) {
      setHydratedRequestKey(null);
      return;
    }

    const initialAnswers: Record<string, Set<string>> = {};
    const initialCustomInputs: Record<string, string> = {};
    request.questions.forEach((q) => {
      initialAnswers[q.question] = new Set<string>();
      initialCustomInputs[q.question] = '';
    });

    const draft = readDialogDraft<AskUserQuestionDraft>('askUserQuestion', request.requestId, request.deadlineMs, request.dialogToken);
    if (draft?.answers) {
      for (const [question, labels] of Object.entries(draft.answers)) {
        if (Array.isArray(labels)) {
          initialAnswers[question] = new Set(labels.filter((label): label is string => typeof label === 'string'));
        }
      }
    }
    if (draft?.customInputs && typeof draft.customInputs === 'object') {
      for (const [question, value] of Object.entries(draft.customInputs)) {
        if (typeof value === 'string') {
          initialCustomInputs[question] = value.slice(0, MAX_CUSTOM_INPUT_LENGTH);
        }
      }
    }
    setAnswers(initialAnswers);
    setCustomInputs(initialCustomInputs);
    setCurrentQuestionIndex(
      typeof draft?.currentQuestionIndex === 'number' && Number.isInteger(draft.currentQuestionIndex)
        ? Math.max(0, draft.currentQuestionIndex)
        : 0,
    );
    setIsCollapsed(draft?.isCollapsed === true);
    setHydratedRequestKey(request.dialogToken ?? request.requestId);
  }, [isOpen, request?.requestId, request?.dialogToken, request?.deadlineMs]);

  useEffect(() => {
    const requestId = request?.requestId;
    const deadlineMs = request?.deadlineMs;
    if (!isOpen || requestId === undefined || hydratedRequestKey !== (request?.dialogToken ?? requestId)) {
      return;
    }
    const serializedAnswers: Record<string, string[]> = {};
    for (const [question, labels] of Object.entries(answers)) {
      serializedAnswers[question] = Array.from(labels);
    }
    writeDialogDraft('askUserQuestion', requestId, {
      deadlineMs,
      dialogToken: request?.dialogToken,
      answers: serializedAnswers,
      customInputs,
      currentQuestionIndex,
      isCollapsed,
    });
  }, [
    answers,
    customInputs,
    currentQuestionIndex,
    hydratedRequestKey,
    isCollapsed,
    isOpen,
    request?.requestId,
    request?.dialogToken,
    request?.deadlineMs,
  ]);

  // Keyboard event handling - separate effect to avoid frequent listener registration/removal
  useEffect(() => {
    if (!isOpen || !request) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isEditableEventTarget(e.target)) {
        return;
      }

      if (e.key === 'Escape') {
        handleCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, request, handleCancel]);

  if (!isOpen || !request) {
    return null;
  }

  if (normalizedQuestions.length === 0) {
    return (
      <div className="permission-dialog-overlay">
        <div className="ask-user-question-dialog">
          <h3 className="ask-user-question-dialog-title">
            {t('askUserQuestion.title', 'AI 有一些问题想问你')}
          </h3>
          <p className="question-text">
            {t('askUserQuestion.invalidFormat', '问题数据格式不支持，请取消后重试。')}
          </p>
          <div className="ask-user-question-dialog-actions">
            <button className="action-button secondary" onClick={handleCancel}>
              {t('askUserQuestion.cancel', '取消')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // FIX: Ensure currentQuestionIndex does not go out of bounds
  // When request changes cause normalizedQuestions length to decrease,
  // currentQuestionIndex may still hold the old value (since useEffect state updates are async)
  const safeQuestionIndex = Math.max(0, Math.min(currentQuestionIndex, normalizedQuestions.length - 1));
  const currentQuestion = normalizedQuestions[safeQuestionIndex];

  // FIX: Additional defensive check to prevent currentQuestion being undefined in edge cases
  // This can happen during React concurrent rendering or state update timing issues
  if (!currentQuestion) {
    return (
      <div className="permission-dialog-overlay">
        <div className="ask-user-question-dialog">
          <h3 className="ask-user-question-dialog-title">
            {t('askUserQuestion.title', 'AI 有一些问题想问你')}
          </h3>
          <p className="question-text">
            {t('askUserQuestion.loading', '正在加载问题...')}
          </p>
          <div className="ask-user-question-dialog-actions">
            <button className="action-button secondary" onClick={handleCancel}>
              {t('askUserQuestion.cancel', '取消')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const isLastQuestion = safeQuestionIndex === normalizedQuestions.length - 1;
  const currentAnswerSet = answers[currentQuestion.question] || new Set<string>();
  const currentCustomInput = customInputs[currentQuestion.question] || '';
  const isOtherSelected = currentAnswerSet.has(OTHER_OPTION_MARKER);

  const handleOptionToggle = (label: string) => {
    setAnswers((prev) => {
      const newAnswers = { ...prev };
      const currentSet = new Set(newAnswers[currentQuestion.question] || []);

      if (currentQuestion.multiSelect) {
        // Multi-select mode: toggle option
        if (currentSet.has(label)) {
          currentSet.delete(label);
        } else {
          currentSet.add(label);
        }
      } else {
        // Single-select mode: clear and set new option
        currentSet.clear();
        currentSet.add(label);
      }

      newAnswers[currentQuestion.question] = currentSet;
      return newAnswers;
    });

    // Auto-focus the input field when "Other" option is selected
    if (label === OTHER_OPTION_MARKER) {
      setTimeout(() => {
        customInputRef.current?.focus();
      }, 0);
    }
  };

  const handleCustomInputChange = (value: string) => {
    // Limit input length to prevent excessively long input
    const sanitizedValue = value.slice(0, MAX_CUSTOM_INPUT_LENGTH);
    setCustomInputs((prev) => ({
      ...prev,
      [currentQuestion.question]: sanitizedValue,
    }));
  };

  const handleNext = () => {
    if (isLastQuestion) {
      handleSubmitFinal();
    } else {
      setCurrentQuestionIndex((prev) => prev + 1);
    }
  };

  const handleBack = () => {
    if (safeQuestionIndex > 0) {
      setCurrentQuestionIndex((prev) => Math.max(0, prev - 1));
    }
  };

  const handleSubmitFinal = () => {

    const formattedAnswers: Record<string, string | string[]> = {};
    normalizedQuestions.forEach((q) => {
      const selectedSet = answers[q.question] || new Set<string>();
      const customText = customInputs[q.question] || '';

      // Filter out the "Other" marker, get actually selected options
      const selectedLabels = Array.from(selectedSet).filter(label => label !== OTHER_OPTION_MARKER);

      // If "Other" is selected and has custom input, add the custom input to answers
      if (selectedSet.has(OTHER_OPTION_MARKER) && customText.trim()) {
        selectedLabels.push(customText.trim());
      }

      if (selectedLabels.length > 0) {
        formattedAnswers[q.question] = q.multiSelect ? selectedLabels : selectedLabels[0]!;
      }
    });

    submit(() => onSubmit(request.requestId, formattedAnswers));
  };

  // Check if we can proceed:
  // 1. A regular option (not "Other") is selected
  // 2. Or "Other" is selected with valid custom input
  const hasRegularSelection = Array.from(currentAnswerSet).some(label => label !== OTHER_OPTION_MARKER);
  const hasValidCustomInput = isOtherSelected && currentCustomInput.trim().length > 0;
  const canProceed = hasRegularSelection || hasValidCustomInput;

  return (
    <div aria-busy={waiting} className={`permission-dialog-overlay ${isCollapsed ? 'collapsed-mode' : ''}`}>
      <div inert={waiting} className={`ask-user-question-dialog ${isCollapsed ? 'collapsed' : 'expanded'} ${isTimeWarning ? 'time-warning' : ''}`}>
        {/* Header area - with collapse/expand button */}
        <div className="ask-user-question-dialog-header">
          <h3 className="ask-user-question-dialog-title">
            {t('askUserQuestion.title', 'AI 有一些问题想问你')}
          </h3>
          <button
            className="collapse-toggle-button"
            onClick={() => setIsCollapsed(!isCollapsed)}
            title={isCollapsed ? t('askUserQuestion.expand', '展开') : t('askUserQuestion.collapse', '收起')}
            aria-label={isCollapsed ? t('askUserQuestion.expand', '展开') : t('askUserQuestion.collapse', '收起')}
            aria-expanded={!isCollapsed}
          >
            <span className={`codicon codicon-chevron-${isCollapsed ? 'up' : 'down'}`} />
          </button>
        </div>

        {/* Timeout warning notice */}
        {isTimeWarning && !isCollapsed && (
          <div className="timeout-warning-banner">
            <span className="codicon codicon-warning" />
            <span>{t('askUserQuestion.timeoutWarning', '请尽快回答，对话框将在 {{seconds}} 秒后自动关闭', { seconds: remainingSeconds })}</span>
          </div>
        )}

        {/* Brief hint in collapsed state */}
        {isCollapsed ? (
          <div className="collapsed-hint">
            <span className="collapsed-progress">
              {t('askUserQuestion.progress', '问题 {{current}} / {{total}}', {
                current: safeQuestionIndex + 1,
                total: normalizedQuestions.length,
              })}
            </span>
            {isTimeWarning && (
              <span className="collapsed-timer warning">
                <span className="codicon codicon-warning" />
                {formatCountdown(remainingSeconds)}
              </span>
            )}
            <button
              className="action-button primary expand-button"
              onClick={() => setIsCollapsed(false)}
            >
              {t('askUserQuestion.clickToAnswer', '点击回答')}
            </button>
          </div>
        ) : (
          <>
            <div className="ask-user-question-dialog-progress-row">
              <span className="ask-user-question-dialog-progress">
                {t('askUserQuestion.progress', '问题 {{current}} / {{total}}', {
                  current: safeQuestionIndex + 1,
                  total: normalizedQuestions.length,
                })}
              </span>
              {/* Countdown display */}
              <span className={`countdown-timer ${isTimeWarning ? 'warning' : ''}`}>
                <span className="codicon codicon-clock" />
                <span className="countdown-time">{formatCountdown(remainingSeconds)}</span>
              </span>
            </div>

            {/* Question area */}
            <div className="ask-user-question-dialog-question">
              <div className="question-header">
                <span className="question-tag">{currentQuestion.header}</span>
              </div>
              <p className="question-text">{currentQuestion.question}</p>

              {/* Options list */}
              <div className="question-options">
                {currentQuestion.options.map((option) => {
                  const isSelected = currentAnswerSet.has(option.label);
                  return (
                    <button
                      key={option.label}
                      className={`question-option ${isSelected ? 'selected' : ''}`}
                      onClick={() => handleOptionToggle(option.label)}
                    >
                      <div className="option-checkbox">
                        {currentQuestion.multiSelect ? (
                          <span className={`codicon codicon-${isSelected ? 'check' : 'blank'}`} />
                        ) : (
                          <span className={`codicon codicon-${isSelected ? 'circle-filled' : 'circle-outline'}`} />
                        )}
                      </div>
                      <div className="option-content">
                        <div className="option-label">{option.label}</div>
                        <div className="option-description">{option.description}</div>
                      </div>
                    </button>
                  );
                })}

                {/* "Other" option - allows custom user input */}
                <button
                  className={`question-option other-option ${isOtherSelected ? 'selected' : ''}`}
                  onClick={() => handleOptionToggle(OTHER_OPTION_MARKER)}
                >
                  <div className="option-checkbox">
                    {currentQuestion.multiSelect ? (
                      <span className={`codicon codicon-${isOtherSelected ? 'check' : 'blank'}`} />
                    ) : (
                      <span className={`codicon codicon-${isOtherSelected ? 'circle-filled' : 'circle-outline'}`} />
                    )}
                  </div>
                  <div className="option-content">
                    <div className="option-label">{t('askUserQuestion.otherOption', '其他')}</div>
                    <div className="option-description">{t('askUserQuestion.otherOptionDesc', '输入自定义答案')}</div>
                  </div>
                </button>
              </div>

              {/* Custom input field - only shown when "Other" is selected */}
              {isOtherSelected && (
                <div className="custom-input-container">
                  <textarea
                    ref={customInputRef}
                    className="custom-input"
                    value={currentCustomInput}
                    onChange={(e) => handleCustomInputChange(e.target.value)}
                    placeholder={t('askUserQuestion.customInputPlaceholder', '请输入您的答案...')}
                    rows={3}
                    maxLength={MAX_CUSTOM_INPUT_LENGTH}
                  />
                </div>
              )}

              {/* Hint text */}
              {currentQuestion.multiSelect && (
                <p className="question-hint">
                  {t('askUserQuestion.multiSelectHint', '可以选择多个选项')}
                </p>
              )}
            </div>

            {/* Action buttons */}
            <div className="ask-user-question-dialog-actions">
              <button
                className="action-button secondary"
                onClick={handleCancel}
              >
                {t('askUserQuestion.cancel', '取消')}
              </button>

              <div className="action-buttons-right">
                {safeQuestionIndex > 0 && (
                  <button
                    className="action-button secondary"
                    onClick={handleBack}
                  >
                    {t('askUserQuestion.back', '上一步')}
                  </button>
                )}

                <button
                  className={`action-button primary ${!canProceed ? 'disabled' : ''}`}
                  onClick={handleNext}
                  disabled={!canProceed}
                >
                  {isLastQuestion
                    ? t('askUserQuestion.submit', '提交')
                    : t('askUserQuestion.next', '下一步')}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default AskUserQuestionDialog;
