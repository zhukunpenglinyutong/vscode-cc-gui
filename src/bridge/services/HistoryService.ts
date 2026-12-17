import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { convertClaudeSessionEntrypoint, cwdMatchesProject, findClaudeSessionFile, isValidSessionId, sanitizeProjectPath, shouldIncludeClaudeHistorySession } from './historyEntrypoint';
import {
  isSubagentSidechainCompletedFromJsonl,
  resolveSubagentSidechainFile,
} from './subagentSidechain';
import { loadCodexHistoryRowsFromFile, summarizeCodexHistoryRows, transformCodexHistoryRows } from './codexHistoryTransform';
import {
  CodexSubagentHistoryLoader,
  PendingException as CodexSubagentPendingException,
  MAX_STATUS_REQUESTS as CODEX_MAX_SUBAGENT_STATUS_REQUESTS,
  type SubagentStatusRequest,
} from './codexSubagentHistoryLoader';
import { imageBlockFromLocalPath, restoreClaudeImageReferencesInContent } from './claudeImageRestore';
import { workspaceImageLoader } from './ClaudeHistoryImages';
import { isClaudeNoResponsePlaceholder } from './claudeConversationChain';
import { claudeHistoryRows } from './ClaudeHistoryRows';
import { CodexHistoryCache } from './codexHistoryCache';
import { BindingEvidence, evidenceOwner } from './PageChannel';
import { HistoryAnnotations, parseAnnotation, type AnnotationAction } from './historyAnnotations';
import { codexImageTagRegex, imagePathFromCodexImageTagMatch, stripCodexInlineImageTags as stripCodexInlineImageTagsText } from './codexImageTags';
import { isRecord } from './codemossJsonStore';
import { captureListedFile, matchesHistoryIdentity } from './historyDeletionFile';
import { HistoryDeletion, type HistoryDeleteList, type CheckHistoryBusy } from './historyDeletion';
import { GrokHistoryReader } from './GrokHistoryReader';
import { OmpHistoryReader } from './OmpHistoryReader';
import { DshHistoryReader } from './DshHistoryReader';
import { ZcodeHistoryReader } from './ZcodeHistoryReader';
import { MiniMaxHistoryReader } from './MiniMaxHistoryReader';
import { hasLocalHistorySupport, isRuntimeProvider, type RuntimeProviderId } from '../../cli/cliTools';
import { inputKey, type ChatBinding } from './ChatSessions';
import { normalizeCodexUserTextForHistory } from './codexHistoryUserText';
import type { CodexHistory } from './CodexHistory';
import type { BridgeMessage } from '../types';
import { RepositoryHistory } from './RepositoryHistory';

const USER_INPUT_BY_SESSION_KEY = 'ccg.userInputBySession';
/** Head/tail lite-read window (64KB), matching jetbrains-cc-gui's SessionLiteReader.LITE_READ_BUF_SIZE. */
const LITE_HEAD_BYTES = 65536;

type CallWebviewJson = (webview: vscode.Webview, functionName: string, payload: unknown) => void;
type CodexHistoryRole = 'user' | 'assistant';
type CodexHistorySource = 'user_input' | 'assistant_output' | 'system_context';

interface CodexHistoryMessage {
  type: CodexHistoryRole;
  content: string;
  displayContent: string;
  rawContent: string;
  contentSource: CodexHistorySource;
  timestamp: string;
  raw?: { message: { content: Array<Record<string, unknown>> } };
}

export class HistoryService {
  private readonly context: vscode.ExtensionContext;
  private readonly log: vscode.OutputChannel;
  private readonly callWebviewJson: CallWebviewJson;
  private readonly getWorkspacePath: () => string;
  private readonly deletion = new HistoryDeletion();
  private readonly repositories = new RepositoryHistory(
    () => !!this.claudeDirectory && vscode.workspace.isTrusted
      && this.context.globalState.get('ccg.session_git_repository_matching_enabled') === true,
    () => this.getClaudeProjectsDir(),
  );
  private readonly chats = new BindingEvidence<{ id: string; provider: string; workspace: string }>();
  private codexSubagentLoader: CodexSubagentHistoryLoader | null = null;
  private readonly inFlightCodexSubagentRequests = new Set<string>();
  private readonly inFlightCodexStatusSessions = new Set<string>();

  constructor(
    context: vscode.ExtensionContext,
    log: vscode.OutputChannel,
    callWebviewJson: CallWebviewJson,
    getWorkspacePath: () => string = () => '',
    private readonly isHistoryBusy: CheckHistoryBusy = () => true,
    private readonly claudeDirectory?: () => string,
  ) {
    this.context = context;
    this.log = log;
    this.callWebviewJson = callWebviewJson;
    this.getWorkspacePath = getWorkspacePath;
  }

  recordSessionId(sessionId: string, webview: vscode.Webview, provider: string | undefined): void {
    if (!isValidSessionId(sessionId) || !evidenceOwner(webview)) return;
    if (provider && isRuntimeProvider(provider)) {
      this.chats.set(webview, { id: sessionId, provider, workspace: this.getWorkspacePath() });
    }
    if (provider !== 'claude' || this.claudeDirectory) return;
    try {
      const dir = path.join(os.homedir(), '.codemoss');
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const file = this.getSessionIndexFile();
      const index: Record<string, number> = fs.existsSync(file)
        ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
      if (!index[sessionId]) {
        index[sessionId] = Date.now();
        fs.writeFileSync(file, JSON.stringify(index, null, 2), 'utf8');
      }
    } catch { /* ignore */ }
  }

  appendCodexHistoryMessage(sessionId: string, role: 'user' | 'assistant', content: any, timestamp?: string): void {
    if (!sessionId) return;
    try {
      const normalizedText = this.extractCodexTextFromContent(content);
      const rawBlocks = this.extractCodexBlocksFromContent(content);
      const normalizedMessage = this.buildCodexHistoryMessage(
        role,
        normalizedText,
        timestamp ?? new Date().toISOString(),
        undefined,
        rawBlocks,
      );
      if (!normalizedMessage) {
        this.log.appendLine(`[HISTORY_DEBUG] appendCodexHistoryMessage dropped non-displayable ${role} content for sessionId="${sessionId}"`);
        return;
      }
      void this.codexCache().append(sessionId, normalizedMessage).catch(() => {
        this.log.appendLine('[HISTORY] Codex cache update failed');
      });
    } catch {
      this.log.appendLine('[HISTORY] Codex cache unavailable');
    }
  }

  extractCodexTextFromContent(content: any): string {
    if (typeof content === 'string') return this.stripCodexInlineImageTags(content).trim();
    if (!Array.isArray(content)) return '';
    const parts: string[] = [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      if ((block.type === 'text' || block.type === 'output_text' || block.type === 'input_text') && typeof block.text === 'string') {
        const cleaned = this.stripCodexInlineImageTags(block.text).trim();
        if (cleaned) parts.push(cleaned);
      }
    }
    return parts.join('\n').trim();
  }

  extractCodexBlocksFromContent(content: any): Array<Record<string, unknown>> {
    if (typeof content === 'string') {
      return this.parseCodexBlocksFromText(content);
    }
    if (!Array.isArray(content)) return [];

    const blocks: Array<Record<string, unknown>> = [];
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const candidate = block as Record<string, unknown>;
      const type = typeof candidate.type === 'string' ? candidate.type : '';
      if (type === 'text' || type === 'output_text' || type === 'input_text') {
        const text = typeof candidate.text === 'string' ? candidate.text : '';
        blocks.push(...this.parseCodexBlocksFromText(text));
        continue;
      }
      const normalizedImageBlock = this.normalizeCodexImageBlock(candidate);
      if (normalizedImageBlock) {
        blocks.push(normalizedImageBlock);
        continue;
      }
      const normalizedToolBlock = this.normalizeCodexToolBlock(candidate);
      if (normalizedToolBlock) {
        blocks.push(normalizedToolBlock);
      }
    }
    return blocks;
  }

  private shouldApplyStoredCodexUserInput(text: string): boolean {
    return normalizeCodexUserTextForHistory(text).trim().length > 0;
  }

  private buildCodexHistoryMessage(
    role: CodexHistoryRole,
    rawText: string,
    timestamp: string,
    displayOverride?: string,
    rawBlocks?: Array<Record<string, unknown>>,
  ): CodexHistoryMessage | null {
    const normalizedRaw = String(rawText || '').trim();
    const normalizedBlocks = Array.isArray(rawBlocks) ? rawBlocks.filter(Boolean) : [];
    if (!normalizedRaw && normalizedBlocks.length === 0) return null;

    if (role === 'assistant') {
      return {
        type: 'assistant',
        content: normalizedRaw,
        displayContent: normalizedRaw,
        rawContent: normalizedRaw,
        contentSource: 'assistant_output',
        timestamp,
        ...(normalizedBlocks.length > 0 ? { raw: { message: { content: normalizedBlocks } } } : {}),
      };
    }

    const explicitDisplay = typeof displayOverride === 'string' ? displayOverride.trim() : '';
    // Re-run the normalizer even over a stored display string: entries cached by
    // older builds (pre recommended_plugins stripping, upstream bdcf21b2) heal on
    // read instead of needing a persisted-index version bump. The normalizer is
    // idempotent over anything it produces, so fresh entries are unaffected.
    const normalizedDisplay = normalizeCodexUserTextForHistory(explicitDisplay || normalizedRaw);
    const contentSource: CodexHistorySource = normalizedDisplay ? 'user_input' : 'system_context';
    if (!normalizedDisplay) return null;
    const normalizedUserBlocks = normalizedBlocks.length > 0
      ? this.normalizeCodexUserHistoryBlocks(normalizedBlocks, normalizedDisplay)
      : [];

    return {
      type: 'user',
      content: normalizedDisplay,
      displayContent: normalizedDisplay,
      rawContent: normalizedRaw,
      contentSource,
      timestamp,
      ...(normalizedUserBlocks.length > 0 ? { raw: { message: { content: normalizedUserBlocks } } } : {}),
    };
  }

  private materializeCodexHistoryMessages(messages: any[]): CodexHistoryMessage[] {
    const normalized: CodexHistoryMessage[] = [];
    let upgradedLegacyEntries = 0;
    for (const message of Array.isArray(messages) ? messages : []) {
      const role = message?.type === 'assistant' ? 'assistant' : message?.type === 'user' ? 'user' : null;
      if (!role) continue;
      const timestamp = typeof message?.timestamp === 'string' && message.timestamp.trim()
        ? message.timestamp
        : new Date().toISOString();
      const isLegacyEntry = typeof message?.displayContent !== 'string' || typeof message?.rawContent !== 'string';
      const rawText = typeof message?.rawContent === 'string'
        ? message.rawContent
        : typeof message?.content === 'string'
          ? message.content
          : '';
      const displayOverride = typeof message?.displayContent === 'string' ? message.displayContent : undefined;
      const rawBlocks = Array.isArray(message?.raw?.message?.content)
        ? message.raw.message.content
        : undefined;
      const normalizedMessage = this.buildCodexHistoryMessage(role, rawText, timestamp, displayOverride, rawBlocks);
      if (normalizedMessage) {
        normalized.push(normalizedMessage);
        if (isLegacyEntry) {
          upgradedLegacyEntries += 1;
        }
      }
    }
    if (upgradedLegacyEntries > 0) {
      this.log.appendLine(`[HISTORY_DEBUG] materializeCodexHistoryMessages upgraded legacy entries=${upgradedLegacyEntries}/${Array.isArray(messages) ? messages.length : 0}`);
    }
    return normalized;
  }

  private getCodexMessageDisplayText(message: any): string {
    if (typeof message?.displayContent === 'string' && message.displayContent.trim()) {
      return message.displayContent.trim();
    }
    if (message?.type === 'user' && typeof message?.content === 'string') {
      return normalizeCodexUserTextForHistory(message.content);
    }
    if (typeof message?.content === 'string') {
      return message.content.trim();
    }
    return '';
  }

  private normalizeCodexUserHistoryBlocks(
    blocks: Array<Record<string, unknown>>,
    displayText: string,
  ): Array<Record<string, unknown>> {
    const nonTextBlocks = blocks.filter((block) => block?.type !== 'text');
    const trimmed = String(displayText || '').trim();
    return trimmed
      ? [{ type: 'text', text: trimmed }, ...nonTextBlocks]
      : nonTextBlocks;
  }

  private isFallbackSessionTitle(title: string | undefined, sessionId: string): boolean {
    const normalized = String(title || '').trim();
    if (!normalized) return true;
    return normalized === sessionId || normalized === sessionId.slice(0, 8);
  }

  private deduplicateHistorySessions(sessions: Array<Record<string, any>>): Array<Record<string, any>> {
    const deduplicated = new Map<string, Record<string, any>>();
    for (const session of sessions) {
      const sessionId = typeof session?.sessionId === 'string' ? session.sessionId : '';
      if (!sessionId) continue;
      const provider = typeof session?.provider === 'string' && session.provider.trim()
        ? session.provider.trim()
        : 'unknown';
      const key = `${provider}::${sessionId}`;
      const existing = deduplicated.get(key);
      if (!existing) {
        deduplicated.set(key, session);
        continue;
      }

      const existingTs = new Date(existing.lastTimestamp || 0).getTime();
      const incomingTs = new Date(session.lastTimestamp || 0).getTime();
      const preferred = incomingTs >= existingTs ? session : existing;
      const fallback = preferred === session ? existing : session;

      deduplicated.set(key, {
        ...preferred,
        title: this.isFallbackSessionTitle(preferred.title, sessionId) && !this.isFallbackSessionTitle(fallback.title, sessionId)
          ? fallback.title
          : preferred.title || fallback.title,
        messageCount: Math.max(preferred.messageCount || 0, fallback.messageCount || 0),
        isFavorited: preferred.isFavorited || fallback.isFavorited,
        favoritedAt: Math.max(preferred.favoritedAt || 0, fallback.favoritedAt || 0) || undefined,
        entrypoint: preferred.entrypoint || fallback.entrypoint,
      });
    }
    return Array.from(deduplicated.values());
  }

  loadHistoryData(provider: string, webview: vscode.Webview): void {
    const listing = this.deletion.begin(webview, provider, this.getWorkspacePath());
    if (provider === 'codex') {
      this.loadCodexHistoryData(webview, listing);
      return;
    }
    if (provider === 'grok') {
      this.loadGrokHistoryData(webview);
      return;
    }
    if (provider === 'omp') {
      this.loadOmpHistoryData(webview, listing);
      return;
    }
    if (provider === 'minimax') {
      this.loadMiniMaxHistoryData(webview);
      return;
    }
    if (provider === 'dsh') {
      // DSH history lives in the persistent host — fetched over RPC, async.
      void this.loadDshHistoryData(webview);
      return;
    }
    if (provider === 'zcode') {
      // ZCode history is a live app-server query via channel-manager — async.
      void this.loadZcodeHistoryData(webview);
      return;
    }
    // Kimi / OpenCode / PI: chat works, but there is no local history reader yet.
    // Must not fall through to Claude's ~/.claude/projects scan — that incorrectly
    // shows Claude sessions under other CLI providers.
    if (provider !== 'claude' && !hasLocalHistorySupport(provider)) {
      this.log.appendLine(`[HISTORY] loadHistoryData: provider="${provider}" has no local history support`);
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: true,
          sessions: [],
          total: 0,
          favorites: {},
          historyUnsupported: true,
          provider,
        }),
      });
      return;
    }
    const projectsDir = this.getClaudeProjectsDir();
    const { favorites, vscTitles, generatedTitles } = this.annotations('claude').read();

    let pluginSessionIds = new Set<string>();
    try {
      const indexFile = this.getSessionIndexFile();
      if (fs.existsSync(indexFile)) {
        const index: Record<string, number> = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
        pluginSessionIds = new Set(Object.keys(index));
      }
    } catch { /* ignore */ }

    const usageStats = this.context.globalState.get<any>('ccg.usageStats') ?? { sessions: [] };
    for (const s of (usageStats.sessions ?? [])) {
      if (s.sessionId && (!s.provider || s.provider === 'claude')) pluginSessionIds.add(s.sessionId);
    }

    const codemossTitles = this.manualTitles();

    const sessions: any[] = [];

    try {
      if (!fs.existsSync(projectsDir)) {
        webview.postMessage({ type: 'history_data', content: JSON.stringify({ success: true, sessions: [], total: 0, favorites }) });
        return;
      }

      // Scope the scan to the current workspace's own project directory (matching the Claude
      // CLI's own naming), so sessions from unrelated projects never leak into this list. This
      // also lets us drop the entrypoint filter below: directory-scoping already guarantees
      // every session here belongs to this project, whether it was started via CLI or this GUI.
      const scopedProjectDir = sanitizeProjectPath(this.getWorkspacePath());
      const projectDirs = scopedProjectDir
        ? [scopedProjectDir]
        : fs.readdirSync(projectsDir);

      for (const projectDir of projectDirs) {
        const projectPath = path.join(projectsDir, projectDir);
        if (!fs.existsSync(projectPath) || !fs.statSync(projectPath).isDirectory()) continue;

        for (const file of fs.readdirSync(projectPath)) {
          if (!file.endsWith('.jsonl')) continue;
          const sessionId = file.replace(/\.jsonl$/, '');
          // When scoped to this workspace's own project dir, directory membership already guarantees
          // the session belongs here — matching jetbrains-cc-gui, we show every valid session,
          // including CLI-started ones the plugin never recorded. The plugin-id gate only applies in
          // the unscoped fallback (no workspace) to avoid leaking unrelated projects' sessions.
          if (!scopedProjectDir && pluginSessionIds.size > 0 && !pluginSessionIds.has(sessionId)) continue;

          const filePath = path.join(projectsDir, projectDir, `${sessionId}.jsonl`);
          try {
            if (this.claudeDirectory && !captureListedFile(projectsDir, filePath)) continue;
            const stat = fs.statSync(filePath);
            // Lite-read head/tail (64KB each) so session-list metadata matches jetbrains-cc-gui's
            // ClaudeSessionLiteReader exactly (counts + title priority), keeping the two panels consistent.
            const { head, tail } = this.titleWindows(filePath);

            // Skip whole session if the first line marks it as a sidechain.
            if (this.liteIsSidechainFirstLine(head)) continue;

            const entrypoint = this.liteExtractJsonStringField(head, 'entrypoint', false) ?? '';
            const messageCount = this.liteCountMessagesInHead(head);
            if (messageCount === 0) continue;

            // CLI-native title priority: customTitle > aiTitle (tail then head) > lastPrompt > summary > firstPrompt.
            const customTitle =
              this.liteExtractJsonStringField(tail, 'customTitle', true) ??
              this.liteExtractJsonStringField(head, 'customTitle', true);
            const cliDerivedTitle = customTitle ??
              this.liteExtractJsonStringField(tail, 'aiTitle', true) ??
              this.liteExtractJsonStringField(head, 'aiTitle', true) ??
              this.liteExtractJsonStringField(tail, 'lastPrompt', true) ??
              this.liteExtractJsonStringField(tail, 'summary', true) ??
              this.liteExtractFirstPromptFromHead(head) ??
              '';

            const localTitle = vscTitles[sessionId] || codemossTitles.get(sessionId) || customTitle || '';
            // Metadata-only sessions (no derived title and no local override) are skipped, matching IDEA.
            if (!cliDerivedTitle && !localTitle) continue;

            const title = localTitle || generatedTitles[sessionId] || cliDerivedTitle || sessionId.slice(0, 8);
            if (!this.liteIsValidSession(sessionId, cliDerivedTitle || title)) continue;

            if (!scopedProjectDir && !shouldIncludeClaudeHistorySession(entrypoint || undefined, pluginSessionIds.has(sessionId))) {
              continue;
            }
            listing.include(sessionId, projectsDir, filePath);
            sessions.push({
              sessionId,
              title,
              hasCustomTitle: !!localTitle,
              messageCount,
              lastTimestamp: stat.mtime.toISOString(),
              fileSize: stat.size,
              entrypoint: entrypoint || undefined,
              isFavorited: !!favorites[sessionId],
              favoritedAt: favorites[sessionId]?.favoritedAt,
              provider: 'claude',
            });
          } catch { /* skip */ }
        }
      }
    } catch { /* ignore */ }

    const deduplicatedSessions = this.deduplicateHistorySessions(sessions);
    // Do not add sibling checkouts to the deletion or annotation evidence.
    deduplicatedSessions.push(...this.repositories.discover(webview, this.getWorkspacePath(),
      new Set(deduplicatedSessions.map(row => row.sessionId))));
    deduplicatedSessions.sort((a, b) => new Date(b.lastTimestamp).getTime() - new Date(a.lastTimestamp).getTime());
    webview.postMessage({
      type: 'history_data',
      content: JSON.stringify({
        success: true, sessions: deduplicatedSessions, total: deduplicatedSessions.length, favorites,
        provider: listing.provider, listId: listing.listId,
      }),
    });
  }

  deepSearchHistory(provider: string, webview: vscode.Webview): void {
    this.loadHistoryData(provider, webview);
  }

  previewRepository(message: BridgeMessage, binding: ChatBinding, history: CodexHistory) {
    return this.repositories.preview(message, binding, history);
  }

  private async loadDshHistoryData(webview: vscode.Webview): Promise<void> {
    try {
      const { favorites, vscTitles } = this.annotations('dsh').read();
      const reader = new DshHistoryReader(this.context);
      const result = await reader.getSessionsForProject(this.getWorkspacePath());
      const toIso = (value: unknown): string => {
        const ms = typeof value === 'number' && Number.isFinite(value) ? value : 0;
        return ms > 0 ? new Date(ms).toISOString() : new Date(0).toISOString();
      };
      const sessions = result.sessions.map((session: any) => ({
        sessionId: session.sessionId,
        // Prefer user-renamed titles so list and chat header stay in sync.
        title: vscTitles[session.sessionId] || session.title,
        messageCount: session.messageCount ?? 0,
        lastTimestamp: toIso(session.lastTimestamp),
        firstTimestamp: toIso(session.firstTimestamp),
        cwd: session.cwd,
        provider: 'dsh',
        isFavorited: Boolean(favorites[session.sessionId]),
        favoritedAt: favorites[session.sessionId]?.favoritedAt,
      }));
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: result.success,
          sessions,
          total: sessions.length,
          favorites,
          error: result.error,
        }),
      });
    } catch (error: any) {
      this.log.appendLine(`[BRIDGE] loadDshHistoryData error: ${error?.message || error}`);
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: false,
          sessions: [],
          total: 0,
          error: String(error?.message || error),
        }),
      });
    }
  }
  private async loadZcodeHistoryData(webview: vscode.Webview): Promise<void> {
    try {
      const { favorites, vscTitles } = this.annotations('zcode').read();
      const reader = new ZcodeHistoryReader(this.context);
      const result = await reader.getSessionsForProject(this.getWorkspacePath());
      const toIso = (value: unknown): string => {
        const ms = typeof value === 'number' && Number.isFinite(value) ? value : 0;
        return ms > 0 ? new Date(ms).toISOString() : new Date(0).toISOString();
      };
      const sessions = result.sessions.map((session) => ({
        sessionId: session.sessionId,
        // Prefer user-renamed titles so list and chat header stay in sync.
        title: vscTitles[String(session.sessionId)] || session.title,
        messageCount: session.messageCount ?? 0,
        lastTimestamp: toIso(session.lastTimestamp),
        firstTimestamp: toIso(session.firstTimestamp),
        cwd: session.cwd,
        provider: 'zcode',
        isFavorited: Boolean(favorites[String(session.sessionId)]),
        favoritedAt: favorites[String(session.sessionId)]?.favoritedAt,
      }));
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: result.success,
          sessions,
          total: sessions.length,
          favorites,
          error: result.error,
        }),
      });
    } catch (error: any) {
      this.log.appendLine(`[BRIDGE] loadZcodeHistoryData error: ${error?.message || error}`);
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: false,
          sessions: [],
          total: 0,
          error: String(error?.message || error),
        }),
      });
    }
  }

  private loadGrokHistoryData(webview: vscode.Webview): void {
    try {
      const { favorites, vscTitles } = this.annotations('grok').read();
      const reader = new GrokHistoryReader();
      const workspace = this.getWorkspacePath();
      const result = reader.getSessionsForProject(workspace);
      const sessions = (result.sessions || []).map((session) => ({
        sessionId: session.sessionId,
        // Prefer user-renamed titles so list and chat header stay in sync.
        title: vscTitles[session.sessionId] || session.title,
        messageCount: session.messageCount,
        lastTimestamp: new Date(session.lastTimestamp).toISOString(),
        firstTimestamp: new Date(session.firstTimestamp).toISOString(),
        cwd: session.cwd,
        provider: 'grok',
        isFavorited: Boolean(favorites[session.sessionId]),
        fileSize: session.fileSize,
      }));
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: result.success,
          sessions,
          total: sessions.length,
          favorites,
          error: result.error,
        }),
      });
    } catch (error: any) {
      this.log.appendLine(`[BRIDGE] loadGrokHistoryData error: ${error?.message || error}`);
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: false,
          sessions: [],
          total: 0,
          error: String(error?.message || error),
        }),
      });
    }
  }

  private loadOmpHistoryData(webview: vscode.Webview, listing: HistoryDeleteList): void {
    try {
      const { favorites, vscTitles } = this.annotations('omp').read();
      const reader = new OmpHistoryReader();
      const workspace = this.getWorkspacePath();
      const result = reader.getSessionsForProject(workspace);
      for (const session of result.sessions) listing.include(session.sessionId, reader.sessionsRoot, session.filePath);
      const sessions = (result.sessions || []).map((session) => ({
        sessionId: session.sessionId,
        // Prefer user-renamed titles so list and chat header stay in sync.
        title: vscTitles[session.sessionId] || session.title,
        messageCount: session.messageCount,
        lastTimestamp: new Date(session.lastTimestamp).toISOString(),
        firstTimestamp: new Date(session.firstTimestamp).toISOString(),
        cwd: session.cwd,
        provider: 'omp',
        isFavorited: Boolean(favorites[session.sessionId]),
        favoritedAt: favorites[session.sessionId]?.favoritedAt,
        fileSize: session.fileSize,
      }));
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: result.success, provider: listing.provider, listId: listing.listId,
          sessions,
          total: sessions.length,
          favorites,
          error: result.error,
        }),
      });
    } catch (error: any) {
      this.log.appendLine(`[BRIDGE] loadOmpHistoryData error: ${error?.message || error}`);
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: false,
          sessions: [],
          total: 0,
          error: String(error?.message || error),
        }),
      });
    }
  }
  private loadMiniMaxHistoryData(webview: vscode.Webview): void {
    try {
      const { favorites, vscTitles } = this.annotations('minimax').read();
      const reader = new MiniMaxHistoryReader();
      const workspace = this.getWorkspacePath();
      const result = reader.getSessionsForProject(workspace);
      const sessions = (result.sessions || []).map((session) => ({
        sessionId: session.sessionId,
        // Prefer user-renamed titles so list and chat header stay in sync.
        title: vscTitles[session.sessionId] || session.title,
        messageCount: session.messageCount,
        lastTimestamp: new Date(session.lastTimestamp).toISOString(),
        firstTimestamp: new Date(session.firstTimestamp).toISOString(),
        cwd: session.cwd,
        provider: 'minimax',
        isFavorited: Boolean(favorites[session.sessionId]),
        favoritedAt: favorites[session.sessionId]?.favoritedAt,
        fileSize: session.fileSize,
      }));
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: result.success,
          sessions,
          total: sessions.length,
          favorites,
          error: result.error,
        }),
      });
    } catch (error: any) {
      this.log.appendLine(`[BRIDGE] loadMiniMaxHistoryData error: ${error?.message || error}`);
      webview.postMessage({
        type: 'history_data',
        content: JSON.stringify({
          success: false,
          sessions: [],
          total: 0,
          error: String(error?.message || error),
        }),
      });
    }
  }

  /** Read first. A missing, stale or unreadable transcript must not retire a live chat. */
  async loadSession(sessionId: string, provider: RuntimeProviderId, webview: vscode.Webview,
    commit?: () => vscode.Webview | undefined): Promise<boolean> {
    const workspace = this.getWorkspacePath();
    let messages: unknown[] | undefined;
    try {
      if (isValidSessionId(sessionId) && workspace) {
        const rows = this.readSession(sessionId, provider, workspace);
        messages = Array.isArray(rows) ? rows : await rows;
      }
    } catch {
      this.log.appendLine('[BRIDGE] history read failed');
    }
    if (!messages?.length || workspace !== this.getWorkspacePath()) {
      if (!commit) webview.postMessage({ type: 'session_messages', content: '[]' });
      return false;
    }
    const target = commit ? commit() : webview;
    if (!target) return false;
    this.chats.set(target, { id: sessionId, provider, workspace });
    target.postMessage({ type: 'session_messages', content: JSON.stringify(messages) });
    return true;
  }

  // Preview callbacks need typed rows, not the legacy session_messages envelope.
  // Perform all fallible reads before retiring the previous panel binding.
  async readClaudePreview(sessionId: string, signal?: AbortSignal) {
    const workspace = this.getWorkspacePath();
    if (!this.claudeDirectory || !workspace || !isValidSessionId(sessionId)) return;
    const root = this.getClaudeProjectsDir();
    const file = path.join(root, sanitizeProjectPath(workspace), sessionId + '.jsonl');
    await fs.promises.access(file, fs.constants.R_OK);
    const before = captureListedFile(root, file);
    if (!before || signal?.aborted) return;
    const text = await fs.promises.readFile(file, { encoding:'utf8', signal });
    if (signal?.aborted || workspace !== this.getWorkspacePath() || root !== this.getClaudeProjectsDir()
        || before.version !== captureListedFile(root, file)?.version) return;
    const rows = this.readClaudeSessionFile(file, sessionId, workspace, text);
    if (!rows.length || !rows.every(isRecord)) return;
    const { vscTitles, generatedTitles } = this.annotations('claude').read();
    const manual = vscTitles[sessionId] || this.manualTitles().get(sessionId);
    return { rows, title: manual || generatedTitles[sessionId] || '', generated: !manual };
  }

  // Never let a native preview read fall back to the shared legacy transcript cache.
  async readCodexPreview(history: CodexHistory, binding: ChatBinding, sessionId: string, signal: AbortSignal) {
    const view = binding.page.view;
    try {
      const workspace = this.getWorkspacePath();
      const root = workspace && fs.realpathSync(workspace);
      if (!root || root !== fs.realpathSync(binding.cwd)) return;
      const result = await history.read(binding, sessionId, signal);
      if (result && !signal.aborted && binding.page.view === view && evidenceOwner(view)
          && workspace === this.getWorkspacePath() && root === fs.realpathSync(binding.cwd)) {
        // A cold bookmark has no native list from which to inherit the scoped name.
        const manual = this.annotations('codex').read().vscTitles[sessionId];
        return { ...result, title: manual || result.title, generated: !manual };
      }
    } catch {
      this.log.appendLine('[HISTORY] Codex session unavailable');
    }
  }

  private readClaudeHistory(sessionId: string, workspace: string) {
    const root = this.getClaudeProjectsDir();
    const file = path.join(root, sanitizeProjectPath(workspace), sessionId + '.jsonl');
    if (this.claudeDirectory && !captureListedFile(root, file)) return [];
    return fs.existsSync(file) ? this.readClaudeSessionFile(file, sessionId, workspace) : [];
  }

  private readSession(sessionId: string, provider: RuntimeProviderId, workspace: string) {
    switch (provider) {
      case 'dsh':
      case 'zcode': return this.readRemoteSession(sessionId, provider, workspace);
      case 'grok': return new GrokHistoryReader().getSessionMessages(sessionId, workspace);
      case 'omp': return new OmpHistoryReader().getSessionMessages(sessionId, workspace);
      case 'minimax': return new MiniMaxHistoryReader().getSessionMessages(sessionId, workspace);
      case 'claude': return this.readClaudeHistory(sessionId, workspace);
      case 'codex': {
        const live = this.readCodexMessages(sessionId);
        if (live.length) return live;
        const cached = this.codexCache().getScoped(sessionId);
        return cached?.messages.length ? this.materializeCodexHistoryMessages(cached.messages)
          : this.readCodexMessages(sessionId, true);
      }
      default: return [];
    }
  }

  private async readRemoteSession(sessionId: string, provider: 'dsh' | 'zcode', workspace: string) {
    const reader = provider === 'dsh' ? new DshHistoryReader(this.context) : new ZcodeHistoryReader(this.context);
    const result = await reader.getSessionsForProject(workspace);
    const listed = result.success && result.sessions.some((row: unknown) =>
      isRecord(row) && row.sessionId === sessionId && row.provider === provider
      && typeof row.cwd === 'string' && (row.cwd === '' ? provider === 'dsh' : cwdMatchesProject(row.cwd, workspace)));
    if (!listed || this.getWorkspacePath() !== workspace) return [];
    return reader.getSessionMessages(sessionId, workspace);
  }

  deleteHistorySession(content: string, webview: vscode.Webview): Promise<void> {
    return this.deleteListedSessions(content, webview, false);
  }

  deleteHistorySessions(content: string, webview: vscode.Webview): Promise<void> {
    return this.deleteListedSessions(content, webview, true);
  }

  private deleteListedSessions(content: string, webview: vscode.Webview, batch: boolean): Promise<void> {
    return this.deletion.run(webview, content, batch, this.getWorkspacePath(), this.isHistoryBusy,
      (provider, ids) => this.clearDeletedMetadata(provider, ids));
  }

  private async clearDeletedMetadata(provider: string, ids: string[]): Promise<void> {
    // Typed input has no provider tag. Preserve it when ownership cannot be proven.
    const changes: Thenable<void>[] = [this.annotations(provider).clear(ids)];
    if (provider === 'codex') changes.push(this.codexCache().remove(ids));
    await Promise.all(changes);
  }

  exportHistorySession(content: string, webview: vscode.Webview): void {
    try {
      const parsed = this.safeJson<any>(content, { sessionId: content });
      const sessionId = String(parsed.sessionId ?? content).trim();
      const title = String(parsed.title ?? '');
      // Provider-routed export (upstream HistoryExportService): CLI providers
      // whose sessions live outside the Claude/Codex stores read via their reader.
      const exportProvider = String(parsed.provider ?? '').trim();
      if (exportProvider === 'zcode') {
        void (async () => {
          const messages = await new ZcodeHistoryReader(this.context)
            .getSessionMessages(sessionId, this.getWorkspacePath());
          if (!sessionId || messages.length === 0) {
            this.callWebviewJson(webview, 'onExportSessionData', { error: 'Session not found', sessionId });
            return;
          }
          this.callWebviewJson(webview, 'onExportSessionData', {
            sessionId,
            title: title || sessionId.slice(0, 8),
            exportedAt: new Date().toISOString(),
            messages,
          });
        })().catch((e) => this.callWebviewJson(webview, 'onExportSessionData', { error: e?.message || String(e) }));
        return;
      }
      if (exportProvider === 'minimax') {
        const messages = new MiniMaxHistoryReader().getSessionMessages(sessionId, this.getWorkspacePath());
        if (!sessionId || messages.length === 0) {
          this.callWebviewJson(webview, 'onExportSessionData', { error: 'Session not found', sessionId });
          return;
        }
        this.callWebviewJson(webview, 'onExportSessionData', {
          sessionId,
          title: title || sessionId.slice(0, 8),
          exportedAt: new Date().toISOString(),
          messages,
        });
        return;
      }
      const messages = this.readSessionMessages(sessionId);
      if (!sessionId || messages.length === 0) {
        this.callWebviewJson(webview, 'onExportSessionData', { error: 'Session not found', sessionId });
        return;
      }
      this.callWebviewJson(webview, 'onExportSessionData', {
        sessionId,
        title: title || sessionId.slice(0, 8),
        exportedAt: new Date().toISOString(),
        messages,
      });
    } catch (e: any) {
      this.callWebviewJson(webview, 'onExportSessionData', { error: e.message });
    }
  }

  readSessionMessages(sessionId: string): any[] {
    if (!this.isValidSessionId(sessionId)) {
      this.log.appendLine(`[BRIDGE] readSessionMessages rejected invalid sessionId="${sessionId}"`);
      return [];
    }

    const projectsDir = this.getClaudeProjectsDir();
    if (fs.existsSync(projectsDir)) {
      for (const projectDir of this.getClaudeProjectDirsToScan(projectsDir)) {
        const filePath = path.join(projectsDir, projectDir, `${sessionId}.jsonl`);
        if (!fs.existsSync(filePath)) continue;
        return this.readClaudeSessionFile(filePath, sessionId);
      }
    }

    const liveMessages = this.readCodexMessages(sessionId);
    if (liveMessages.length > 0) return liveMessages;

    const entry = this.codexCache().get(sessionId);
    if (entry?.messages?.length) return this.materializeCodexHistoryMessages(entry.messages);

    return this.readCodexMessages(sessionId, true);
  }

  private titleWindows(file: string) {
    const fd = fs.openSync(file,'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buffer = Buffer.alloc(Math.min(size, LITE_HEAD_BYTES));
      const read = (offset: number) => buffer.toString('utf8',0,fs.readSync(fd,buffer,0,buffer.length,offset));
      const head = read(0);
      return { head, tail:size <= buffer.length ? head : read(size - buffer.length) };
    } finally {
      fs.closeSync(fd);
    }
  }

  private manualTitles(strict = false) {
    const result = new Map<string,string>();
    const file = path.join(os.homedir(), '.codemoss', 'session-titles.json');
    try {
      const data: unknown = JSON.parse(fs.readFileSync(file,'utf8'));
      if (!isRecord(data)) throw new Error('Invalid titles');
      for (const [key, value] of Object.entries(data)) {
        if (isRecord(value) && typeof value.customTitle === 'string') result.set(key,value.customTitle);
      }
    } catch (error) {
      // A broken legacy title store must not hide native history. Refuse regeneration.
      if (strict && (!isRecord(error) || error.code !== 'ENOENT')) throw error;
    }
    return result;
  }

  hasManualClaudeTitle(id: string) {
    if (this.manualTitles(true).get(id)) return true;
    const root = this.getClaudeProjectsDir();
    const file = path.join(root, sanitizeProjectPath(this.getWorkspacePath()), id + '.jsonl');
    if (!captureListedFile(root,file)) return true;
    const { head, tail } = this.titleWindows(file);
    return !!(this.liteExtractJsonStringField(tail,'customTitle',true)
      || this.liteExtractJsonStringField(head,'customTitle',true));
  }

  verifiesClaudeAnnotation(view: vscode.Webview, id: string, listId: string) {
    return this.deletion.providerFor(view,this.getWorkspacePath(),listId) === 'claude'
      && this.deletion.verifiesClaudeRow(view,id,this.getClaudeProjectsDir());
  }

  annotations(provider: string): HistoryAnnotations {
    return new HistoryAnnotations(this.context.globalState, this.getWorkspacePath(), provider);
  }

  updateHistoryTitle(content: string, webview: vscode.Webview) {
    return this.changeAnnotation('update_history_title', content, webview);
  }

  deleteHistoryTitle(content: string, webview: vscode.Webview) {
    return this.changeAnnotation('delete_history_title', content, webview);
  }

  toggleFavoriteSession(content: string, webview: vscode.Webview) {
    return this.changeAnnotation('toggle_favorite', content, webview);
  }

  private async changeAnnotation(action: AnnotationAction, content: string, webview: vscode.Webview) {
    const type = action + '_result';
    try {
      if (!evidenceOwner(webview)) throw new Error('Stale chat');
      const input = parseAnnotation(content);
      const workspace = this.getWorkspacePath();
      const chat = this.chats.get(webview);
      // Chat renames also arrive when the SDK assigns a new ID, before any list exists.
      const fromChat = action === 'update_history_title' && !input.listId && chat?.id === input.id;
      const provider = fromChat
        ? (chat.workspace === workspace ? chat.provider : undefined)
        : this.deletion.providerFor(webview, workspace, input.listId);
      if (!provider || (input.provider && input.provider !== provider)) throw new Error('Stale history');
      if (this.claudeDirectory && !fromChat && (!input.listId
        || !this.deletion.verifiesClaudeRow(webview, input.id, this.getClaudeProjectsDir()))) {
        throw new Error('Refresh Claude history before renaming');
      }
      const result = await this.annotations(provider).apply(action, input);
      webview.postMessage({ type, content: JSON.stringify({ success: true, ...result }) });
      return result;
    } catch {
      webview.postMessage({ type, content: JSON.stringify({ success: false, error: 'Refresh history and retry.' }) });
    }
  }

  loadSubagentSession(content: string, webview: vscode.Webview): void {
    const payload = this.safeJson<any>(content, {});
    const sessionId = String(payload.sessionId ?? payload.leafSessionId ?? payload.sidechainSessionId ?? '').trim();
    const toolUseId = payload.toolUseId ? String(payload.toolUseId) : undefined;
    const agentId = payload.agentId ? String(payload.agentId) : undefined;
    const agentPath = payload.agentPath ? String(payload.agentPath) : undefined;
    const provider = payload.provider ? String(payload.provider) : undefined;

    if (provider === 'codex') {
      this.loadCodexSubagentSession(webview, { sessionId, toolUseId, agentId, agentPath, provider });
      return;
    }

    try {
      // Claude Code stores background-agent transcripts beside the parent session:
      //   ~/.claude/projects/<project>/<sessionId>/subagents/agent-<agentId>.jsonl
      // Reading the parent session JSONL here previously returned the wrong
      // messages and never set `completed`, so StatusPanel polling could not
      // recover after a missed live task_notification.
      const sidechain = this.readSubagentSidechainMessages(sessionId, agentId);
      const messages = sidechain.messages;
      // Omit `messages` when nothing was found: the webview merges responses
      // and an empty array would wipe a previously loaded transcript.
      this.callWebviewJson(webview, 'onSubagentHistoryLoaded', {
        success: messages.length > 0,
        completed: sidechain.completed,
        status: messages.length > 0 ? (sidechain.completed ? 'completed' : 'running') : 'running',
        sessionId,
        provider,
        toolUseId,
        agentId,
        agentPath,
        ...(messages.length > 0 && { messages }),
        error: messages.length > 0 ? undefined : 'Subagent session not found',
      });
    } catch (e: any) {
      this.callWebviewJson(webview, 'onSubagentHistoryLoaded', {
        success: false,
        completed: false,
        status: 'error',
        sessionId,
        provider,
        toolUseId,
        agentId,
        agentPath,
        error: e.message,
      });
    }
  }

  /**
   * Codex subagent transcripts live in rollout files under ~/.codex/sessions;
   * the loader resolves the child thread from the parent's sub_agent_activity
   * events (or a legacy agentPath scan) and converts the turn to frontend
   * messages. Pending (not-yet-written) lookups come back as status 'running'
   * so the webview keeps polling instead of locking in an error.
   */
  private loadCodexSubagentSession(
    webview: vscode.Webview,
    request: {
      sessionId: string;
      toolUseId?: string;
      agentId?: string;
      agentPath?: string;
      provider?: string;
    },
  ): void {
    const { sessionId, toolUseId, agentId, agentPath, provider } = request;
    const requestKey = `codex:${sessionId}:${toolUseId ?? ''}:${agentPath ?? ''}`;
    if (!this.inFlightCodexSubagentRequests.add(requestKey)) {
      return;
    }
    const base = { sessionId, provider, toolUseId, agentId, agentPath };
    try {
      const result = this.getCodexSubagentLoader().load(sessionId, toolUseId, agentPath, { imageBlockFromLocalPath });
      this.callWebviewJson(webview, 'onSubagentHistoryLoaded', {
        ...base,
        success: true,
        completed: result.status === 'completed',
        status: result.status,
        agentId: result.agentThreadId ?? agentId,
        agentPath: result.agentPath ?? agentPath,
        messages: result.messages,
        error: result.error,
      });
    } catch (e: any) {
      const pending = e instanceof CodexSubagentPendingException;
      if (!pending) {
        this.log.appendLine(`[SubagentHistory] Failed to load Codex subagent log: ${e?.message || e}`);
      }
      this.callWebviewJson(webview, 'onSubagentHistoryLoaded', {
        ...base,
        success: false,
        completed: false,
        status: pending ? 'running' : 'error',
        error: e?.message || 'Unknown error',
      });
    } finally {
      this.inFlightCodexSubagentRequests.delete(requestKey);
    }
  }

  /**
   * Batched lightweight Codex subagent lifecycle statuses (no transcript).
   * Backs the webview's useCodexSubagentStatusPolling loop; responses are
   * delivered via onSubagentStatusesLoaded.
   */
  loadSubagentStatuses(content: string, webview: vscode.Webview): void {
    const payload = this.safeJson<any>(content, {});
    const sessionId = typeof payload.sessionId === 'string' ? payload.sessionId : undefined;
    const provider = typeof payload.provider === 'string' ? payload.provider : undefined;
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : undefined;
    const response: Record<string, unknown> = { sessionId, provider, requestId, statuses: [] };

    const send = () => this.callWebviewJson(webview, 'onSubagentStatusesLoaded', response);

    let agents: SubagentStatusRequest[];
    try {
      if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId)) {
        throw new Error('Invalid sessionId');
      }
      if (!requestId || !/^[A-Za-z0-9_:-]{1,256}$/.test(requestId)) {
        throw new Error('Invalid requestId');
      }
      if (provider !== 'codex') {
        throw new Error('Invalid provider');
      }
      if (!Array.isArray(payload.agents)) {
        throw new Error('Invalid agents');
      }
      if (payload.agents.length > CODEX_MAX_SUBAGENT_STATUS_REQUESTS) {
        throw new Error('Too many agents');
      }
      agents = payload.agents.map((agent: any): SubagentStatusRequest => {
        if (!agent || typeof agent !== 'object') {
          throw new Error('Invalid agent request');
        }
        return {
          toolUseId: typeof agent.toolUseId === 'string' ? agent.toolUseId : undefined,
          agentPath: typeof agent.agentPath === 'string' ? agent.agentPath : undefined,
          agentId: typeof agent.agentId === 'string' ? agent.agentId : undefined,
        };
      });
    } catch (e: any) {
      response.success = false;
      response.error = e?.message || 'Invalid request';
      send();
      return;
    }

    if (!this.inFlightCodexStatusSessions.add(sessionId)) {
      response.success = false;
      response.error = 'Codex subagent status request already in progress';
      send();
      return;
    }
    try {
      const results = this.getCodexSubagentLoader().loadStatuses(sessionId, agents);
      response.success = true;
      response.statuses = results.map((result) => ({
        ...(result.toolUseId != null && { toolUseId: result.toolUseId }),
        ...(result.agentPath != null && { agentPath: result.agentPath }),
        ...(result.agentId != null && { agentId: result.agentId }),
        success: result.success,
        completed: result.status === 'completed',
        status: result.status,
        ...(result.error != null && { error: result.error }),
      }));
    } catch (e: any) {
      this.log.appendLine(`[SubagentHistory] Failed to load Codex subagent statuses: ${e?.message || e}`);
      response.success = false;
      response.error = e?.message || 'Unknown error';
    } finally {
      this.inFlightCodexStatusSessions.delete(sessionId);
    }
    send();
  }

  private getCodexSubagentLoader(): CodexSubagentHistoryLoader {
    if (!this.codexSubagentLoader) {
      this.codexSubagentLoader = new CodexSubagentHistoryLoader(this.getCodexSessionsDir());
    }
    return this.codexSubagentLoader;
  }

  /**
   * Locate and parse a background-agent sidechain transcript.
   * Returns empty messages when the file is not present yet (agent still starting).
   */
  private readSubagentSidechainMessages(
    parentSessionId: string,
    agentId: string | undefined,
  ): { messages: any[]; completed: boolean } {
    if (!parentSessionId || !agentId) {
      return { messages: [], completed: false };
    }
    const filePath = this.findSubagentSidechainFile(parentSessionId, agentId);
    if (!filePath) {
      return { messages: [], completed: false };
    }
    // Sidechain rows are the same Claude JSONL shape as parent sessions; reuse
    // the normalizer but do not restore stored user inputs (agents have none).
    const messages = this.readClaudeSessionFile(filePath, parentSessionId);
    return {
      messages,
      completed: this.isSubagentTranscriptCompleted(filePath, messages),
    };
  }

  private findSubagentSidechainFile(parentSessionId: string, agentId: string): string | null {
    const projectsDir = this.getClaudeProjectsDir();
    if (!fs.existsSync(projectsDir)) return null;
    return resolveSubagentSidechainFile(
      projectsDir,
      this.getClaudeProjectDirsToScan(projectsDir),
      parentSessionId,
      agentId,
    );
  }

  /**
   * A sidechain is complete when an assistant message ends with stop_reason
   * end_turn (or equivalent terminal reasons). Prefer scanning the raw file so
   * we still detect completion if message normalization drops stop_reason.
   */
  private isSubagentTranscriptCompleted(filePath: string, messages: any[]): boolean {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      if (isSubagentSidechainCompletedFromJsonl(raw)) return true;
    } catch {
      // fall through to message-list heuristic
    }

    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const msg = messages[i];
      if (msg?.type !== 'assistant') continue;
      const stop = msg?.raw?.message?.stop_reason ?? msg?.raw?.stop_reason;
      if (stop === 'end_turn' || stop === 'stop_sequence') return true;
      break;
    }
    return false;
  }

  convertToCliSession(content: string, webview: vscode.Webview): void {
    const sessionId = content.trim();
    const result = this.convertClaudeSessionEntrypoint(sessionId);
    this.callWebviewJson(webview, 'onConversionResult', result);
  }

  private loadCodexHistoryData(webview: vscode.Webview, listing: HistoryDeleteList): void {
    const { favorites, vscTitles } = this.annotations('codex').read();
    const workspacePath = this.getWorkspacePath();
    // Sessions owned by Grok must never appear under Codex history. Older builds
    // incorrectly wrote every provider's [MESSAGE] stream into this cache.
    const grokSessionIds = this.getGrokSessionIdSet(workspacePath);
    // Filter at read time. A bare ID cannot authorize removing another workspace’s cache.
    const sessions: any[] = [];
    let cacheSessionCount = 0;
    let archivedSessionCount = 0;
    let liveSessionCount = 0;

    for (const [sessionId, data] of this.codexCache().entries()) {
      if (grokSessionIds.has(sessionId)) continue;
      const messages = this.materializeCodexHistoryMessages(data.messages);
      if (messages.length === 0) continue;
      const firstUser = messages.find((m: any) => m?.type === 'user' && this.getCodexMessageDisplayText(m).length > 0);
      const firstUserTitle = firstUser ? this.getCodexMessageDisplayText(firstUser) : '';
      const title = vscTitles[sessionId] || (firstUserTitle ? firstUserTitle.slice(0, 80) : sessionId.slice(0, 8));
      const lastTimestamp = data.updatedAt || messages[messages.length - 1]?.timestamp || new Date().toISOString();
      sessions.push({
        sessionId,
        title,
        messageCount: messages.length,
        lastTimestamp,
        isFavorited: !!favorites[sessionId],
        favoritedAt: favorites[sessionId]?.favoritedAt,
        provider: 'codex',
      });
      cacheSessionCount += 1;
    }

    try {
      const archivedDir = this.getCodexArchivedDir();
      if (fs.existsSync(archivedDir)) {
        for (const file of fs.readdirSync(archivedDir)) {
          if (!file.endsWith('.jsonl')) continue;
          const filePath = path.join(archivedDir, file);
          const summary = summarizeCodexHistoryRows(loadCodexHistoryRowsFromFile(filePath), { imageBlockFromLocalPath }, {
            normalizeUserDisplayText: (text) => normalizeCodexUserTextForHistory(text),
          });
          let sessionId = summary?.sessionId ?? '';
          if (!sessionId) {
            const match = file.match(/([0-9a-f]{8,}-[0-9a-f-]{8,})\.jsonl$/i);
            sessionId = match ? match[1] : file.replace(/\.jsonl$/, '');
          }
          if (!sessionId || !summary || summary.messageCount === 0) continue;
          if (grokSessionIds.has(sessionId)) continue;
          if (workspacePath && !cwdMatchesProject(summary.cwd, workspacePath)) continue;
          listing.include(sessionId, archivedDir, filePath);
          sessions.push({
            sessionId,
            title: vscTitles[sessionId] || summary.firstUserText || sessionId.slice(0, 8),
            messageCount: summary.messageCount,
            lastTimestamp: summary.lastTimestamp,
            isFavorited: !!favorites[sessionId],
            favoritedAt: favorites[sessionId]?.favoritedAt,
            provider: 'codex',
          });
          archivedSessionCount += 1;
        }
      }
    } catch { /* ignore */ }

    try {
      for (const filePath of this.getCodexLiveSessionFiles()) {
        const summary = this.summarizeCodexLiveSessionFile(filePath);
        if (!summary?.sessionId || summary.messageCount === 0) continue;
        if (grokSessionIds.has(summary.sessionId)) continue;
        if (workspacePath && !cwdMatchesProject(summary.cwd, workspacePath)) continue;
        listing.include(summary.sessionId, this.getCodexSessionsDir(), filePath);
        const existingIdx = sessions.findIndex(s => s.sessionId === summary.sessionId);
        const nextSession = {
          sessionId: summary.sessionId,
          title: vscTitles[summary.sessionId] || summary.firstUserText || summary.sessionId.slice(0, 8),
          messageCount: summary.messageCount,
          lastTimestamp: summary.lastTimestamp,
          isFavorited: !!favorites[summary.sessionId],
          favoritedAt: favorites[summary.sessionId]?.favoritedAt,
          provider: 'codex',
        };
        if (existingIdx >= 0) {
          const existing = sessions[existingIdx];
          const existingTs = new Date(existing.lastTimestamp || 0).getTime();
          const nextTs = new Date(nextSession.lastTimestamp || 0).getTime();
          const preferredTitle = this.isFallbackSessionTitle(existing.title, summary.sessionId) && !this.isFallbackSessionTitle(nextSession.title, summary.sessionId)
            ? nextSession.title
            : existing.title || nextSession.title;
          sessions[existingIdx] = {
            ...existing,
            ...nextSession,
            title: preferredTitle,
            messageCount: Math.max(existing.messageCount || 0, nextSession.messageCount || 0),
            lastTimestamp: nextTs >= existingTs ? nextSession.lastTimestamp : existing.lastTimestamp,
          };
        } else {
          sessions.push(nextSession);
        }
        liveSessionCount += 1;
      }
    } catch { /* ignore */ }

    const deduplicatedSessions = this.deduplicateHistorySessions(sessions);
    this.log.appendLine(`[HISTORY_DEBUG] codex history sources cache=${cacheSessionCount} archived=${archivedSessionCount} live=${liveSessionCount} merged=${sessions.length} deduped=${deduplicatedSessions.length}`);
    deduplicatedSessions.sort((a, b) => new Date(b.lastTimestamp).getTime() - new Date(a.lastTimestamp).getTime());
    webview.postMessage({
      type: 'history_data',
      content: JSON.stringify({
        success: true, sessions: deduplicatedSessions, total: deduplicatedSessions.length, favorites,
        provider: listing.provider, listId: listing.listId,
      }),
    });
  }

  private readClaudeSessionFile(filePath: string, sessionId: string, resumeWorkspace?: string, snapshot?: string) {
    const restoreUserInput = !!resumeWorkspace;
    const messages: unknown[] = [];
    // Resumed sessions and inserted prompts break B's positional correspondence.
    const userInputsAsTyped = restoreUserInput && !this.claudeDirectory ? this.getStoredUserInputs(sessionId, 'claude') : [];
    let userInputIdx = 0;

    const rawEntries: unknown[] = [];
    for (const line of (snapshot ?? fs.readFileSync(filePath, 'utf8')).split('\n')) {
      if (!line) continue;
      try {
        rawEntries.push(JSON.parse(line));
      } catch {
        if (snapshot !== undefined) throw new Error('History is incomplete. Retry after the writer finishes.');
        // The legacy reader tolerates incomplete lines.
      }
    }

    if (resumeWorkspace && !matchesHistoryIdentity(rawEntries, 'claude', sessionId, fs.realpathSync(resumeWorkspace))) {
      return [];
    }

    // The CLI never deletes rewound messages; it forks the conversation in
    // place via parentUuid, leaving the discarded branch on disk as a dead
    // chain. A linear read would render it as live conversation, so filter to
    // the effective chain first (mirrors jetbrains-cc-gui's conversation-chain).
    const previewSession = resumeWorkspace && this.claudeDirectory ? sessionId : undefined;
    for (const { source: msg, metadata, compact } of claudeHistoryRows(rawEntries, previewSession)) {
      if (compact) {
        messages.push(compact);
        continue;
      }
      try {
        let row = this.sessionMessageFromClaudeJsonlLine(msg);
        if (row?.type === 'user' && userInputIdx < userInputsAsTyped.length) {
          const inner = row.raw.message;
          if (!this.userJsonlRowIsToolOnlyArtifact(inner)) {
            const t = String(userInputsAsTyped[userInputIdx++]).trim();
            if (t) {
              const role = inner?.role ?? 'user';
              const existingContent = Array.isArray(inner?.content) ? inner.content : [];
              const structuralBlocks = existingContent.filter(
                (block: any) => block && typeof block === 'object' && block.type !== 'text',
              );
              row = {
                ...row,
                content: t,
                raw: {
                  message: {
                    ...inner,
                    role,
                    content: [...structuralBlocks, { type: 'text', text: t }],
                  },
                },
              };
            }
          }
        } else if (row?.type === 'user' && restoreUserInput && metadata?.steered === undefined) {
          row = this.applyHistoryUserSkillFoldIfNoStoredInput(row);
        }
        if (row) messages.push(metadata ? { ...row, raw: { ...metadata, ...row.raw } } : row);
      } catch { /* skip */ }
    }
    return messages;
  }

  private readCodexMessages(sessionId: string, archived = false) {
    const workspace = fs.realpathSync(this.getWorkspacePath());
    const root = archived ? this.getCodexArchivedDir() : this.getCodexSessionsDir();
    if (!fs.existsSync(root)) return [];
    const files = archived
      ? fs.readdirSync(root).filter(name => name.endsWith('.jsonl')).map(name => path.join(root, name))
      : this.getCodexLiveSessionFiles();
    for (const file of files) {
      try {
        const rows = loadCodexHistoryRowsFromFile(file, sessionId);
        if (!matchesHistoryIdentity(rows, 'codex', sessionId, workspace)) continue;
        const messages = transformCodexHistoryRows(rows, { imageBlockFromLocalPath }, {
          storedUserInputs: archived ? [] : this.getStoredUserInputs(sessionId, 'codex'),
          shouldApplyStoredUserInput: text => this.shouldApplyStoredCodexUserInput(text),
          normalizeUserDisplayText: text => normalizeCodexUserTextForHistory(text),
        });
        if (messages.length) return messages;
      } catch {
        // An unreadable candidate cannot establish ownership of this request.
      }
    }
    return [];
  }

  private sessionMessageFromClaudeJsonlLine(msg: any): { type: string; content: string; raw: { message: any }; timestamp: string } | null {
    if (msg?.type !== 'user' && msg?.type !== 'assistant') return null;
    const inner = msg.message;
    if (!inner || typeof inner !== 'object') return null;
    const loader = this.claudeDirectory ? workspaceImageLoader(this.getWorkspacePath()) : imageBlockFromLocalPath;
    const c = msg.type === 'user' ? restoreClaudeImageReferencesInContent(inner.content, loader).content : inner.content;

    let textOnly = '';
    if (typeof c === 'string') {
      textOnly = c;
    } else if (Array.isArray(c)) {
      textOnly = c.filter((b: any) => b && b.type === 'text' && typeof b.text === 'string').map((b: any) => b.text).join('');
    } else {
      return null;
    }

    // Claude Code uses this assistant placeholder for commands that do not need
    // a response (e.g. compact); mirrors jetbrains-cc-gui's MessageParser.
    if (isClaudeNoResponsePlaceholder(msg.type, textOnly)) return null;

    const hasBlocks =
      Array.isArray(c) &&
      c.some(
        (b: any) =>
          b &&
          (b.type === 'text' ||
            b.type === 'thinking' ||
            b.type === 'tool_use' ||
            b.type === 'tool_result' ||
            b.type === 'image'),
      );
    if (typeof c === 'string') {
      if (!String(c).trim()) return null;
    } else if (!String(textOnly).trim() && !hasBlocks) {
      return null;
    }

    if (msg.type === 'user' && (textOnly.startsWith('You are a Claude') || textOnly.startsWith('Hello memory agent'))) {
      return null;
    }

    return {
      type: msg.type,
      content: String(textOnly),
      raw: { message: { ...inner, content: c } },
      timestamp: msg.timestamp ?? new Date().toISOString(),
    };
  }

  private userJsonlRowIsToolOnlyArtifact(inner: any): boolean {
    const c = inner?.content;
    if (!Array.isArray(c) || c.length === 0) return false;
    const textFromBlocks = c
      .filter((b: any) => b?.type === 'text')
      .map((b: any) => b.text)
      .join('')
      .trim();
    if (textFromBlocks.length > 0) return false;
    return c.every((b: any) => b && (b.type === 'tool_result' || b.type === 'tool_use'));
  }

  private applyHistoryUserSkillFoldIfNoStoredInput(row: {
    type: string;
    content: string;
    raw: { message: any };
    timestamp: string;
  }): { type: string; content: string; raw: { message: any }; timestamp: string } {
    if (row.type !== 'user' || !this.historyUserMessageLooksLikeExpandedSkill(row.content)) {
      return row;
    }
    const m = String(row.content).match(/^#\s*([^\n]+)/m);
    const h1 = (m && m[1] ? m[1].trim() : '').slice(0, 200);
    const brief = h1
      ? `〔技能/指令展开〕${h1}（本机未存输入原文；可升级扩展后重试以显示输入框内容）`
      : `〔长指令已折叠〕`;
    const inner = row.raw.message;
    return {
      ...row,
      content: brief,
      raw: { message: { ...inner, content: [{ type: 'text', text: brief }] } },
    };
  }

  private historyUserMessageLooksLikeExpandedSkill(text: string): boolean {
    const t = String(text);
    if (t.length < 400) return false;
    const head = t.slice(0, 6000);
    const first = t.trimStart();
    if (!first.startsWith('#') && !/^---\s*$/m.test(t.slice(0, 200))) {
      if (!/^(you are|you're|#)/i.test(first.slice(0, 80)) && t.length < 5000) return false;
    }
    const strong =
      /you are (the|a) /i.test(head) ||
      /你是(本项目的)?智能|管理后台|工作流|Harness|orchestrat|Phase\s*0|核心工作流/i.test(head) ||
      /##\s*(Core|核心|工作流|Workflow|Agent Role|Phase\b)/i.test(t) ||
      /role and instructions|工作流编排/i.test(head);
    if (!strong) {
      if (t.length < 2000) return false;
      return /(^|\n)#\s+\S+/.test(t) && (/\b(skill|sub-skill|subskill)\b/i.test(head) || t.split('\n').length > 40);
    }
    return true;
  }

  private convertClaudeSessionEntrypoint(sessionId: string): Record<string, unknown> {
    return convertClaudeSessionEntrypoint(sessionId, this.getClaudeProjectsDir()) as Record<string, unknown>;
  }

  private isValidSessionId(sessionId: string): boolean {
    return isValidSessionId(sessionId);
  }

  private findClaudeSessionFile(sessionId: string): string | null {
    return findClaudeSessionFile(this.getClaudeProjectsDir(), sessionId);
  }

  private codexCache(): CodexHistoryCache {
    return new CodexHistoryCache(this.context.globalState, this.getWorkspacePath());
  }

  /** Session ids that belong to Grok for the current (or all) project(s). */
  private getGrokSessionIdSet(workspacePath?: string): Set<string> {
    try {
      const reader = new GrokHistoryReader();
      const sessions = workspacePath
        ? reader.listSessionsForProject(workspacePath)
        : reader.listAllSessions();
      return new Set(sessions.map((s) => s.sessionId).filter(Boolean));
    } catch (error: any) {
      this.log.appendLine(`[HISTORY] getGrokSessionIdSet failed: ${error?.message || error}`);
      return new Set();
    }
  }

  private getStoredUserInputs(sessionId: string, provider: 'claude' | 'codex'): string[] {
    const bySid = this.context.globalState.get<Record<string, string[]>>(USER_INPUT_BY_SESSION_KEY) ?? {};
    const key = inputKey(this.getWorkspacePath(), provider, sessionId);
    // Legacy display overrides have no provider. Prefer the original transcript if ambiguous.
    return Array.isArray(bySid[key]) ? bySid[key] : [];
  }

  private getClaudeProjectDirsToScan(projectsDir: string): string[] {
    const scopedProjectDir = sanitizeProjectPath(this.getWorkspacePath());
    return scopedProjectDir ? [scopedProjectDir] : fs.readdirSync(projectsDir);
  }

  private getSessionIndexFile(): string {
    return path.join(os.homedir(), '.codemoss', 'vscode-session-index.json');
  }

  private getClaudeProjectsDir(): string {
    return path.join(this.claudeDirectory?.() ?? path.join(os.homedir(), '.claude'), 'projects');
  }

  private getCodexArchivedDir(): string {
    return path.join(os.homedir(), '.codex', 'archived_sessions');
  }

  private getCodexSessionsDir(): string {
    return path.join(os.homedir(), '.codex', 'sessions');
  }

  private stripCodexInlineImageTags(text: string): string {
    return stripCodexInlineImageTagsText(text);
  }

  private parseCodexBlocksFromText(text: string): Array<Record<string, unknown>> {
    const raw = String(text || '');
    if (!raw.trim()) return [];

    const blocks: Array<Record<string, unknown>> = [];
    const regex = codexImageTagRegex();
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    const cleanTextFragment = (value: string): string => value.replace(/<\/image>/gi, '').trim();

    while ((match = regex.exec(raw)) !== null) {
      const prefix = cleanTextFragment(raw.slice(lastIndex, match.index));
      if (prefix) {
        blocks.push({ type: 'text', text: prefix });
      }
      const imagePath = imagePathFromCodexImageTagMatch(match);
      const imageBlock = imagePath ? imageBlockFromLocalPath(imagePath) : null;
      if (imageBlock) {
        blocks.push(imageBlock);
      }
      lastIndex = regex.lastIndex;
    }

    const suffix = cleanTextFragment(raw.slice(lastIndex));
    if (suffix) {
      blocks.push({ type: 'text', text: suffix });
    }

    return blocks;
  }

  private normalizeCodexImageBlock(candidate: Record<string, unknown>): Record<string, unknown> | null {
    const type = typeof candidate.type === 'string' ? candidate.type : '';
    if (type === 'image') {
      const source = candidate.source;
      if (source && typeof source === 'object') {
        const src = source as Record<string, unknown>;
        if (src.type === 'base64' && typeof src.data === 'string') {
          return {
            type: 'image',
            source: {
              type: 'base64',
              media_type: typeof src.media_type === 'string' ? src.media_type : 'image/png',
              data: src.data,
            },
          };
        }
      }
      if (typeof candidate.src === 'string' && candidate.src.startsWith('data:')) {
        const mediaType = typeof candidate.mediaType === 'string' ? candidate.mediaType : 'image/png';
        return {
          type: 'image',
          source: {
            type: 'base64',
            media_type: mediaType,
            data: candidate.src.replace(/^data:[^;]+;base64,/, ''),
          },
        };
      }
    }

    const possiblePath = [candidate.path, candidate.file_path, candidate.local_path]
      .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
    if (type === 'local_image' || type === 'input_image' || possiblePath) {
      return possiblePath ? imageBlockFromLocalPath(possiblePath) : null;
    }
    return null;
  }

  private normalizeCodexToolBlock(candidate: Record<string, unknown>): Record<string, unknown> | null {
    const type = typeof candidate.type === 'string' ? candidate.type : '';
    if (type === 'tool_use') {
      const name = typeof candidate.name === 'string'
        ? candidate.name
        : typeof candidate.tool_name === 'string'
          ? candidate.tool_name
          : '';
      if (!name) return null;
      return {
        type: 'tool_use',
        id: typeof candidate.id === 'string' ? candidate.id : undefined,
        name,
        input: candidate.input && typeof candidate.input === 'object' ? candidate.input : {},
      };
    }
    if (type === 'tool_result') {
      const toolUseId = typeof candidate.tool_use_id === 'string' ? candidate.tool_use_id : '';
      if (!toolUseId) return null;
      return {
        type: 'tool_result',
        tool_use_id: toolUseId,
        is_error: candidate.is_error === true,
        content: candidate.content ?? '',
      };
    }
    return null;
  }

  private getCodexLiveSessionFiles(): string[] {
    const sessionsDir = this.getCodexSessionsDir();
    if (!fs.existsSync(sessionsDir)) return [];
    const results: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(fullPath);
          continue;
        }
        if (entry.isFile() && entry.name.endsWith('.jsonl')) {
          results.push(fullPath);
        }
      }
    };
    walk(sessionsDir);
    return results;
  }

  private summarizeCodexLiveSessionFile(filePath: string): {
    sessionId: string;
    firstUserText: string;
    messageCount: number;
    lastTimestamp: string;
    cwd?: string;
  } | null {
    try {
      const rows = loadCodexHistoryRowsFromFile(filePath);
      const sessionMeta = rows.find((row) => row?.type === 'session_meta');
      let sessionId = typeof sessionMeta?.payload?.session_id === 'string'
        ? sessionMeta.payload.session_id.trim()
        : typeof sessionMeta?.payload?.id === 'string'
          ? sessionMeta.payload.id.trim()
          : '';
      const summary = summarizeCodexHistoryRows(rows, { imageBlockFromLocalPath }, {
        storedUserInputs: sessionId ? this.getStoredUserInputs(sessionId, 'codex') : [],
        shouldApplyStoredUserInput: (text) => this.shouldApplyStoredCodexUserInput(text),
        normalizeUserDisplayText: (text) => normalizeCodexUserTextForHistory(text),
      });

      if (!sessionId) {
        const match = filePath.match(/([0-9a-f]{8,}-[0-9a-f-]{8,})\.jsonl$/i);
        sessionId = match ? match[1] : '';
      }
      if (!sessionId || !summary) return null;
      return {
        sessionId,
        firstUserText: summary.firstUserText,
        messageCount: summary.messageCount,
        lastTimestamp: summary.lastTimestamp || fs.statSync(filePath).mtime.toISOString(),
        cwd: summary.cwd,
      };
    } catch {
      return null;
    }
  }

  // ==================== Lite-read helpers (parity with jetbrains-cc-gui SessionLiteReader) ====================

  private liteIsSidechainFirstLine(head: string): boolean {
    if (!head) return false;
    const nl = head.indexOf('\n');
    const firstLine = nl >= 0 ? head.slice(0, nl) : head;
    return firstLine.includes('"isSidechain":true') || firstLine.includes('"isSidechain": true');
  }

  private liteCountMessagesInHead(head: string): number {
    if (!head) return 0;
    let count = 0;
    for (const line of head.split('\n')) {
      if (!line.trim()) continue;
      if (line.includes('"isSidechain":true') || line.includes('"isSidechain": true')) continue;
      count++;
    }
    return count;
  }

  private liteIsValidSession(sessionId: string, summary: string): boolean {
    if (sessionId.startsWith('agent-')) return false;
    const s = String(summary || '').trim().toLowerCase();
    if (!s) return false;
    if (s === 'warmup' || s === 'no prompt' || s.startsWith('warmup') || s.startsWith('no prompt')) return false;
    return true;
  }

  /** Extract a JSON string field via raw text scan (resilient to partial lines from byte-truncated head/tail). */
  private liteExtractJsonStringField(text: string, key: string, last: boolean): string | undefined {
    if (!text) return undefined;
    const patterns = [`"${key}":"`, `"${key}": "`];
    let found: string | undefined;
    for (const pattern of patterns) {
      let from = 0;
      for (;;) {
        const idx = text.indexOf(pattern, from);
        if (idx < 0) break;
        const valueStart = idx + pattern.length;
        let i = valueStart;
        let closed = false;
        while (i < text.length) {
          const c = text[i];
          if (c === '\\') { i += 2; continue; }
          if (c === '"') { closed = true; break; }
          i++;
        }
        if (closed) {
          const value = this.liteUnescapeJson(text.slice(valueStart, i));
          if (!last) return value;
          found = value;
        }
        from = i + 1;
      }
    }
    return found;
  }

  private liteUnescapeJson(raw: string): string {
    if (!raw.includes('\\')) return raw;
    try { return JSON.parse(`"${raw}"`); } catch { return raw; }
  }

  private liteExtractFirstPromptFromHead(head: string): string | undefined {
    if (!head) return undefined;
    let commandFallback: string | undefined;
    for (const line of head.split('\n')) {
      if (!line.includes('"type":"user"') && !line.includes('"type": "user"')) continue;
      if (line.includes('"tool_result"')) continue;
      if (line.includes('"isMeta":true') || line.includes('"isMeta": true')) continue;
      if (line.includes('"isCompactSummary":true') || line.includes('"isCompactSummary": true')) continue;

      const contentText = this.liteExtractContentFromLine(line);
      if (!contentText) continue;
      let result = contentText.replace(/\n/g, ' ').trim();
      if (!result) continue;

      if (result.startsWith('<command-name>') && result.includes('</command-name>')) {
        const s = result.indexOf('<command-name>') + 14;
        const e = result.indexOf('</command-name>');
        if (e > s) { commandFallback = result.slice(s, e); continue; }
      }
      if (result.includes('<bash-input>')) {
        const s = result.indexOf('<bash-input>') + 12;
        const e = result.indexOf('</bash-input>');
        if (e > s) return '! ' + result.slice(s, e).trim();
      }
      if (result.startsWith('<') && result.length > 1) {
        const nextChar = result[1];
        if (nextChar >= 'a' && nextChar <= 'z') continue; // skip lowercase XML tags like <ide-context>
      }
      if (result.startsWith('[Request interrupted')) continue;

      if (result.length > 200) result = result.slice(0, 200).trim() + '…';
      return result;
    }
    return commandFallback;
  }

  private liteExtractContentFromLine(line: string): string | undefined {
    const s = this.liteExtractJsonStringField(line, 'content', false);
    if (s) return s;
    if (line.includes('"content":[') || line.includes('"content": [')) {
      try {
        const entry = JSON.parse(line);
        const content = entry?.message?.content;
        if (Array.isArray(content)) {
          const parts: string[] = [];
          for (const block of content) {
            if (block && block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
          }
          const r = parts.join(' ').trim();
          return r || undefined;
        }
        if (typeof content === 'string') return content;
      } catch { /* ignore */ }
    }
    return undefined;
  }

  private safeJson<T>(content: string, fallback: T): T {
    try {
      return JSON.parse(content) as T;
    } catch {
      return fallback;
    }
  }
}
