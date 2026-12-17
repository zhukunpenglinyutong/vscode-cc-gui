import type { ArtifactReviewBatch } from '../webview/src/components/ChatInputBox/hooks/useArtifactReviews';
import { REVIEW_ANNOTATIONS_MAX, REVIEW_TEXT_MAX_CHARS } from '../webview/src/utils/markdownReviewLimits';
import { isRecord } from './pageState';

export interface ReviewTarget { targetId: string; targetEpoch: string }

export function isReviewTarget(value: unknown): value is ReviewTarget {
  if (!isRecord(value) || typeof value.targetId !== 'string' || !value.targetId
    || typeof value.targetEpoch !== 'string' || !value.targetEpoch) return false;
  return !window.__ccguiPageState || (value.targetId === window.__CCGUI_DRAFT_CACHE_KEY__
    && value.targetEpoch === String(window.__ccguiBinding));
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isReviewBatch(value: unknown): value is ArtifactReviewBatch {
  if (!isRecord(value) || !isReviewTarget(value) || typeof value.id !== 'string' || !value.id
    || typeof value.path !== 'string' || !value.path || typeof value.documentHash !== 'string'
    || (value.kind !== undefined && value.kind !== 'quote' && value.kind !== 'review')
    || !Array.isArray(value.annotations) || !value.annotations.length
    || value.annotations.length > REVIEW_ANNOTATIONS_MAX) return false;
  return value.annotations.every((item: unknown) => isRecord(item)
    && typeof item.id === 'string' && item.id && positive(item.startLine) && positive(item.endLine)
    && item.startLine <= item.endLine && Number.isSafeInteger(item.revision)
    && typeof item.selectedText === 'string' && item.selectedText.length <= REVIEW_TEXT_MAX_CHARS
    && typeof item.comment === 'string' && item.comment.length <= REVIEW_TEXT_MAX_CHARS
    && typeof item.sourceText === 'string' && typeof item.status === 'string' && typeof item.precision === 'string'
    && (item.withdrawn === undefined || typeof item.withdrawn === 'boolean')
    && (item.completed === undefined || typeof item.completed === 'boolean'));
}
