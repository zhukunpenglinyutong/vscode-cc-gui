import { isJavaFqcnCandidate, normalizeFileNavigationTarget, parseFileLinkTarget } from './linkify';

/** Canonical GitHub repository URL, used by star/promo banners across the UI. */
export const GITHUB_REPO_URL = 'https://github.com/zhukunpenglinyutong/vscode-cc-gui';
const SAFE_BROWSER_PROTOCOLS = /^(https?|mailto):/i;

/** Regex to detect path traversal: matches ".." as a path segment, not as part of filenames */
const PATH_TRAVERSAL_REGEX = /(^|[\\/])\.\.($|[\\/])/;
const CONTROL_CHAR_REGEX = /[\u0000-\u001f]/;

type ResolveFilePathCallback = (resolvedPath: string | null) => void;

interface PendingResolveEntry {
  callbacks: ResolveFilePathCallback[];
  timeoutId: ReturnType<typeof setTimeout>;
}

// Upper-bound on how long we wait for the JCEF backend to answer a
// resolve_file_path request. Without this, a dropped bridge message,
// closed project, or backend exception would leak the callback forever
// and let the Map grow unbounded over a long session.
const RESOLVE_FILE_PATH_TIMEOUT_MS = 5000;

const resolveFilePathCallbacks = new Map<string, PendingResolveEntry>();
let resolveFilePathHandlerInstalled = false;

function flushPendingCallbacks(path: string, resolvedPath: string | null) {
  const entry = resolveFilePathCallbacks.get(path);
  if (!entry) {
    return;
  }
  clearTimeout(entry.timeoutId);
  resolveFilePathCallbacks.delete(path);
  entry.callbacks.forEach((cb) => {
    try {
      cb(resolvedPath);
    } catch {
      // A misbehaving subscriber must not block siblings from receiving
      // the resolved path or the null-on-timeout signal.
    }
  });
}

function installResolveFilePathHandler() {
  if (resolveFilePathHandlerInstalled) {
    return;
  }

  const originalHandler = window.onFilePathResolved;
  window.onFilePathResolved = (json: string) => {
    if (originalHandler) {
      try {
        originalHandler(json);
      } catch {
        // Ignore errors from legacy handlers
      }
    }

    try {
      const data = JSON.parse(json) as { path?: string; resolvedPath?: string | null };
      const path = data.path;
      const resolvedPath = data.resolvedPath ?? null;
      if (!path) {
        return;
      }
      flushPendingCallbacks(path, resolvedPath);
    } catch {
      // Silently ignore malformed JSON from backend
    }
  };

  resolveFilePathHandlerInstalled = true;
}

/**
 * Resolve a file path asynchronously with a callback.
 * Multiple callers for the same path share a single backend request.
 */
export const resolveFilePathWithCallback = (
  filePath: string,
  callback: ResolveFilePathCallback,
): void => {
  if (!filePath) {
    callback(null);
    return;
  }
  const normalizedPath = normalizeFileNavigationTarget(filePath);
  if (!normalizedPath || !isValidOpenFileTarget(normalizedPath)) {
    callback(null);
    return;
  }

  installResolveFilePathHandler();

  const existing = resolveFilePathCallbacks.get(normalizedPath);
  if (existing) {
    resolveFilePathCallbacks.set(normalizedPath, {
      callbacks: [...existing.callbacks, callback],
      timeoutId: existing.timeoutId,
    });
    return;
  }

  const timeoutId = setTimeout(() => {
    flushPendingCallbacks(normalizedPath, null);
  }, RESOLVE_FILE_PATH_TIMEOUT_MS);

  resolveFilePathCallbacks.set(normalizedPath, {
    callbacks: [callback],
    timeoutId,
  });
  sendBridgeEvent('resolve_file_path', normalizedPath);
};

/**
 * Validate mutating file paths don't contain traversal patterns.
 * Defense-in-depth: backend also validates using canonical paths.
 */
const isValidMutatingPath = (filePath: string): boolean => {
  if (!filePath) return false;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(filePath);
  } catch {
    console.debug('[bridge] isValidMutatingPath: decodeURIComponent failed for:', filePath);
    return false;
  }
  if (CONTROL_CHAR_REGEX.test(filePath) || CONTROL_CHAR_REGEX.test(decodedPath)) {
    return false;
  }
  return !PATH_TRAVERSAL_REGEX.test(filePath) && !PATH_TRAVERSAL_REGEX.test(decodedPath);
};

/**
 * Navigation-only file opening supports relative paths like ../foo.ts and path:line.
 */
const isValidOpenFileTarget = (filePath: string): boolean => {
  if (!filePath) return false;
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(filePath);
  } catch {
    console.debug('[bridge] isValidOpenFileTarget: decodeURIComponent failed for:', filePath);
    return false;
  }

  return !CONTROL_CHAR_REGEX.test(filePath) && !CONTROL_CHAR_REGEX.test(decodedPath);
};

const isValidFqcn = (className: string): boolean => {
  const trimmed = className?.trim();
  if (!trimmed || CONTROL_CHAR_REGEX.test(trimmed)) {
    return false;
  }

  return isJavaFqcnCandidate(trimmed);
};

const callBridge = (payload: string) => {
  if (!window.sendToJava) return false;
  try {
    const result: unknown = window.sendToJava(payload);
    // The original bridge returned void. A newer transport can explicitly refuse.
    return result !== false;
  } catch {
    return false;
  }
};

export const sendBridgeEvent = (event: string, content = '') => {
  return callBridge(`${event}:${content}`);
};

declare global {
  interface Window {
    __ccguiRequest?: (payload: string) => Promise<boolean>;
  }
}

/** A correlated host receipt for sends and binding changes. Never retry on failure. */
export async function requestChatEvent(event: string, payload: object): Promise<boolean> {
  try {
    const body = JSON.stringify(payload);
    return window.__ccguiRequest
      ? (await window.__ccguiRequest(`${event}:${body}`)) === true
      : sendBridgeEvent(event, body);
  } catch {
    return false;
  }
}

export type DropPathResolveRequest = {
  uris?: string[];
  names?: string[];
  texts?: string[];
  absolutePaths?: string[];
};

type DropPathsCallback = (paths: string[]) => void;

const pendingDropPathResolves = new Map<string, {
  callback: DropPathsCallback;
  timeoutId: ReturnType<typeof setTimeout>;
}>();
let dropPathsHandlerInstalled = false;
let dropPathRequestSeq = 0;

function installDropPathsHandler() {
  if (dropPathsHandlerInstalled) return;
  dropPathsHandlerInstalled = true;
  const previous = window.onDropPathsResolved;
  window.onDropPathsResolved = (json: string) => {
    try {
      previous?.(json);
    } catch {
      // ignore previous handler errors
    }
    try {
      const data = typeof json === 'string' ? JSON.parse(json) : json;
      const requestId = String(data?.requestId ?? '');
      const paths = Array.isArray(data?.paths)
        ? data.paths.filter((p: unknown): p is string => typeof p === 'string' && p.trim().length > 0)
        : [];
      const entry = pendingDropPathResolves.get(requestId);
      if (!entry) return;
      clearTimeout(entry.timeoutId);
      pendingDropPathResolves.delete(requestId);
      entry.callback(paths);
    } catch {
      // ignore malformed payload
    }
  };
}

/**
 * Ask the extension host to resolve drag-drop candidates to absolute OS paths.
 * Prefer this over bare webview filenames (Mac/Windows path differences).
 */
export function resolveDropPathsWithHost(
  payload: DropPathResolveRequest,
  callback: DropPathsCallback,
  timeoutMs = 5000,
): void {
  installDropPathsHandler();
  const requestId = `drop-${Date.now()}-${++dropPathRequestSeq}`;
  const timeoutId = setTimeout(() => {
    pendingDropPathResolves.delete(requestId);
    // Fallback: return whatever absolute paths the webview already had
    callback(payload.absolutePaths?.filter(Boolean) ?? []);
  }, timeoutMs);
  pendingDropPathResolves.set(requestId, { callback, timeoutId });
  const sent = sendBridgeEvent(
    'resolve_drop_paths',
    JSON.stringify({
      requestId,
      uris: payload.uris ?? [],
      names: payload.names ?? [],
      texts: payload.texts ?? [],
      absolutePaths: payload.absolutePaths ?? [],
    }),
  );
  if (!sent) {
    clearTimeout(timeoutId);
    pendingDropPathResolves.delete(requestId);
    callback(payload.absolutePaths?.filter(Boolean) ?? []);
  }
}

export const resolveFilePath = (filePath?: string) => {
  if (!filePath) {
    return;
  }
  const normalizedPath = normalizeFileNavigationTarget(filePath);
  if (!normalizedPath || !isValidOpenFileTarget(normalizedPath)) {
    return;
  }
  sendBridgeEvent('resolve_file_path', normalizedPath);
};

export const openFile = (filePath?: string, lineStart?: number, lineEnd?: number) => {
  if (!filePath) {
    return;
  }
  const normalizedPath = normalizeFileNavigationTarget(filePath);
  if (!normalizedPath || !isValidOpenFileTarget(normalizedPath)) {
    return;
  }

  const parsedTarget = parseFileLinkTarget(normalizedPath);
  const pathOnly = parsedTarget?.path ?? normalizedPath;
  const resolvedLineStart = lineStart ?? parsedTarget?.lineStart;
  const resolvedLineEnd = lineEnd ?? parsedTarget?.lineEnd;

  let path = pathOnly;
  if (resolvedLineStart !== undefined && Number.isFinite(resolvedLineStart) && resolvedLineStart > 0) {
    path = (resolvedLineEnd !== undefined && Number.isFinite(resolvedLineEnd) && resolvedLineEnd > 0)
      ? `${pathOnly}:${resolvedLineStart}-${resolvedLineEnd}`
      : `${pathOnly}:${resolvedLineStart}`;
  }
  sendBridgeEvent('open_file', path);
};

export const openClass = (className?: string) => {
  const trimmed = className?.trim();
  if (!trimmed || !isValidFqcn(trimmed)) {
    return;
  }

  sendBridgeEvent('open_class', trimmed);
};

export const openBrowser = (url?: string) => {
  if (!url) {
    return;
  }
  // Defense-in-depth: only allow http, https, and mailto protocols.
  // file: and javascript: are explicitly rejected even though markdown
  // sanitization should strip them before they reach this point.
  if (!SAFE_BROWSER_PROTOCOLS.test(url)) {
    return;
  }
  sendBridgeEvent('open_browser', url);
};

export const sendToJava = (message: string, payload: any = {}) => {
  const payloadStr = typeof payload === 'string' ? payload : JSON.stringify(payload);
  sendBridgeEvent(message, payloadStr);
};

export const refreshFile = (filePath: string) => {
  if (!filePath) return;
  sendToJava('refresh_file', { filePath });
};

export const showDiff = (filePath: string, oldContent: string, newContent: string, title?: string) => {
  if (!isValidMutatingPath(filePath)) {
    return;
  }
  sendToJava('show_diff', { filePath, oldContent, newContent, title });
};

export const showMultiEditDiff = (
  filePath: string,
  edits: Array<{ oldString: string; newString: string; replaceAll?: boolean }>,
  currentContent?: string
) => {
  if (!isValidMutatingPath(filePath)) {
    return;
  }
  sendToJava('show_multi_edit_diff', { filePath, edits, currentContent });
};

/**
 * Show editable diff view for a file
 * Opens IDEA's native diff view where user can selectively accept/reject changes
 * @param filePath - Absolute path to the file
 * @param operations - Array of edit operations
 * @param status - File status: 'A' (added) or 'M' (modified)
 */
export const showEditableDiff = (
  filePath: string,
  operations: Array<{ oldString: string; newString: string; replaceAll?: boolean }>,
  status: 'A' | 'M'
) => {
  // Security: Validate file path (defense-in-depth, backend also validates)
  if (!isValidMutatingPath(filePath)) {
    return;
  }
  sendToJava('show_editable_diff', { filePath, operations, status });
};

/**
 * Show edit preview diff (current content → after edit)
 * Used to preview the effect before executing edits
 * @param filePath - Absolute path to the file
 * @param edits - Array of edit operations to preview
 * @param title - Optional title for the diff view
 */
export const showEditPreviewDiff = (
  filePath: string,
  edits: Array<{ oldString: string; newString: string; replaceAll?: boolean }>,
  title?: string
) => {
  if (!isValidMutatingPath(filePath)) {
    return;
  }
  sendToJava('show_edit_preview_diff', { filePath, edits, title });
};

/**
 * Show edit full diff (original content → modified content)
 * Used to show complete file comparison before and after modification
 * @param filePath - Absolute path to the file
 * @param oldString - The original string that was replaced
 * @param newString - The new string that replaced the original
 * @param originalContent - Optional cached original file content (for full file diff)
 * @param replaceAll - Whether to replace all occurrences
 * @param title - Optional title for the diff view
 */
export const showEditFullDiff = (
  filePath: string,
  oldString: string,
  newString: string,
  originalContent?: string,
  replaceAll?: boolean,
  title?: string
) => {
  if (!isValidMutatingPath(filePath)) {
    return;
  }
  sendToJava('show_edit_full_diff', { filePath, oldString, newString, originalContent, replaceAll, title });
};

/**
 * Show interactive diff view with Apply/Reject buttons
 * Based on the official Claude Code JetBrains plugin implementation
 * @param filePath - Absolute path to the file
 * @param newFileContents - The proposed new content for the file
 * @param tabName - Optional name for the diff tab
 * @param isNewFile - Whether this is a new file (no original content)
 */
export const showInteractiveDiff = (
  filePath: string,
  newFileContents: string,
  tabName?: string,
  isNewFile?: boolean
) => {
  if (!isValidMutatingPath(filePath)) {
    return;
  }
  sendToJava('show_interactive_diff', { filePath, newFileContents, tabName, isNewFile: isNewFile ?? false });
};

/**
 * Rewind files to a specific user message state
 * @param sessionId - Session ID
 * @param userMessageId - User message UUID to rewind to
 */
export const rewindFiles = (sessionId: string, userMessageId: string) => {
  sendToJava('rewind_files', { sessionId, userMessageId });
};

type UndoScope = { requestId: string; sessionId: string; provider: string };
type UndoFile = {
  filePath: string;
  status: 'A' | 'M';
  operations: { toolUseId?: string; oldString: string; newString: string; replaceAll?: boolean }[];
};

export const undoFileChanges = (
  filePath: string,
  status: UndoFile['status'],
  operations: UndoFile['operations'],
  scope: UndoScope,
) => isValidMutatingPath(filePath)
  && sendBridgeEvent('undo_file_changes', JSON.stringify({ filePath, status, operations, ...scope }));

// The host validates each path and returns a result even for a malformed entry.
export const undoAllFileChanges = (files: UndoFile[], scope: UndoScope) =>
  sendBridgeEvent('undo_all_file_changes', JSON.stringify({ files, ...scope }));
