import { isRecord, readPageState, savePageState } from '../contexts/pageState';

export type DialogDraftKind = 'permission' | 'askUserQuestion' | 'planApproval';

const DIALOG_DRAFT_PREFIX = 'ccgui.dialog-draft.';
const WINDOW_NAME_PREFIX = 'ccgui.dialog-drafts:';

function storageKey(kind: DialogDraftKind, requestId: string, dialogToken?: string): string {
  if (window.__CCGUI_DRAFT_CACHE_KEY__) return JSON.stringify([kind, requestId, dialogToken]);
  return `${DIALOG_DRAFT_PREFIX}${kind}.${dialogToken ?? requestId}`;
}

function readWindowNameStore(): Record<string, string> {
  if (!window.name.startsWith(WINDOW_NAME_PREFIX)) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(window.name.slice(WINDOW_NAME_PREFIX.length));
    if (!parsed || typeof parsed !== 'object') {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  } catch {
    // A corrupted store must not poison write/clear (both read-modify-write):
    // returning {} lets the next write overwrite window.name and self-heal.
    return {};
  }
}

function writeWindowNameStore(store: Record<string, string>): void {
  window.name = WINDOW_NAME_PREFIX + JSON.stringify(store);
}

function pageDrafts(): Record<string, unknown> {
  const { dialogDrafts } = readPageState();
  if (!isRecord(dialogDrafts)) return {};
  return Object.fromEntries(Object.entries(dialogDrafts).filter(([, draft]) =>
    isRecord(draft) && typeof draft.dialogToken === 'string' && !!draft.dialogToken
    && typeof draft.deadlineMs === 'number' && Number.isFinite(draft.deadlineMs) && draft.deadlineMs > Date.now()));
}

/** The request identity gates recovery. Components validate their own individual fields. */
export function readDialogDraft<T extends { deadlineMs?: number }>(
  kind: DialogDraftKind,
  requestId: string,
  payloadDeadlineMs?: number,
  dialogToken?: string,
): Record<Extract<keyof T, string>, unknown> | null {
  const key = storageKey(kind, requestId, dialogToken);
  const draft = window.__CCGUI_DRAFT_CACHE_KEY__ ? pageDrafts()[key] : readLegacyDraft(key);
  if (!isRecord(draft) || draft.dialogToken !== dialogToken
    || (draft.deadlineMs ?? 0) !== (payloadDeadlineMs ?? 0)) return null;
  return draft;
}

function readLegacyDraft(key: string): unknown {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (raw) return JSON.parse(raw);
  } catch {
    // Fall through to the same-window store when the page has no storage origin.
  }
  try {
    const raw = readWindowNameStore()[key];
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function writeDialogDraft(
  kind: DialogDraftKind,
  requestId: string,
  draft: { dialogToken?: string; [key: string]: unknown },
): void {
  const key = storageKey(kind, requestId, draft.dialogToken);
  if (window.__CCGUI_DRAFT_CACHE_KEY__) {
    if (!draft.dialogToken || typeof draft.deadlineMs !== 'number'
      || !Number.isFinite(draft.deadlineMs) || draft.deadlineMs <= Date.now()) return;
    savePageState({ dialogDrafts: { ...pageDrafts(), [key]: draft } });
    return;
  }
  const serialized = JSON.stringify(draft);
  try {
    window.sessionStorage.setItem(key, serialized);
    return;
  } catch {
    // The same-window store below covers opaque JCEF pages without a storage origin.
  }
  try {
    writeWindowNameStore({ ...readWindowNameStore(), [key]: serialized });
  } catch {
    // Draft persistence is best-effort.
  }
}

export function clearDialogDraft(kind: DialogDraftKind, requestId: string, dialogToken?: string): void {
  const key = storageKey(kind, requestId, dialogToken);
  if (window.__CCGUI_DRAFT_CACHE_KEY__) {
    const dialogDrafts = pageDrafts();
    delete dialogDrafts[key];
    savePageState({ dialogDrafts });
    return;
  }
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // The same-window store may still be available.
  }
  try {
    const store = readWindowNameStore();
    if (key in store) {
      delete store[key];
      writeWindowNameStore(store);
    }
  } catch {
    // Draft persistence is best-effort.
  }
}
