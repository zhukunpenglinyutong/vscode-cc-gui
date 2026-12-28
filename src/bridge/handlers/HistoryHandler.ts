import { BridgeContext, BridgeHandler, BridgeMessage } from '../types';
import type { ChatBinding } from '../services/ChatSessions';
import type { CodexHistory } from '../services/CodexHistory';
import type { HistoryService } from '../services/HistoryService';
import { isCliOnlyProvider, hasLocalHistorySupport } from '../../cli/cliTools';
import { PreviewAnnotations } from '../services/PreviewAnnotations';
import { requestObject } from '../services/chatRequest';

const changes = new Set(['toggle_favorite','toggle_favorite_session','update_title','update_history_title','regenerate_session_title']);

export class PreviewHistoryHandler {
  private readonly annotations = new PreviewAnnotations();

  constructor(private readonly trusted: (binding: ChatBinding) => boolean,
    private readonly history: (view: BridgeMessage['webview']) => HistoryService,
    private readonly native: () => CodexHistory) {}

  handle(message: BridgeMessage, binding: ChatBinding) {
    const { event, content, webview } = message;
    if (binding.provider === 'gemini' && (event === 'load_subagent_statuses' || event === 'load_subagent_session')) {
      return this.history(webview).cli.gemini.handle(message, binding, () => this.trusted(binding));
    }
    if (isCliOnlyProvider(binding.provider) && (event === 'load_history_data' || event === 'deep_search_history')) {
      const provider = binding.provider;
      const request = content === provider ? undefined : requestObject(content);
      const id = request?.requestId;
      if (content !== provider && (request?.provider !== provider || typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id))) return false;
      const current = () => this.trusted(binding) && binding.page.view === webview && binding.provider === provider;
      return current() && hasLocalHistorySupport(provider)
        && this.history(webview).cli.list(provider,webview,current,typeof id === 'string' ? id : undefined);
    }
    if (event === 'load_turn_directory' || event === 'load_history_turn') {
      return this.trusted(binding) && !!binding.turns?.directory(binding,content,event === 'load_history_turn');
    }
    if (event === 'load_' + binding.provider + '_history_page') {
      return this.trusted(binding) && !!binding.turns?.earlier(binding,content);
    }
    if (event === 'read_repository_history') {
      if (isCliOnlyProvider(binding.provider)) return false;
      return this.trusted(binding) && this.history(webview).previewRepository(message,binding,this.native());
    }
    if (changes.has(event)) return this.annotate(message,binding);
  }

  private async annotate(message: BridgeMessage, binding: ChatBinding) {
    const result = await this.annotations.change(message,binding,this.history(message.webview),this.native(),
      () => this.trusted(binding));
    if (result?.title && result.sessionId === binding.sessionId) {
      binding.titleSource = result.generated ? 'generated' : 'manual';
      binding.title = result.title;
      binding.page.setTitle?.(result.title);
    }
    return !!result;
  }
}

export class HistoryHandler implements BridgeHandler {
  readonly supportedEvents = [
    'load_history_data',
    'load_session',
    'delete_session',
    'delete_history_session',
    'delete_sessions',
    'export_session',
    'toggle_favorite',
    'toggle_favorite_session',
    'update_title',
    'update_history_title',
    'delete_title',
    'deep_search_history',
    'load_subagent_session',
    'load_subagent_statuses',
    'convert_to_cli_session',
  ] as const;

  constructor(private readonly context: BridgeContext) {}

  async handle({ event, content, webview, reply }: BridgeMessage): Promise<boolean> {
    switch (event) {
      case 'load_history_data':
        this.context.callbacks.loadHistoryData(content, webview);
        return true;
      case 'deep_search_history':
        this.context.callbacks.deepSearchHistory(content, webview);
        return true;
      case 'load_session':
        await this.context.callbacks.transition(content, true, webview, reply);
        return true;
      case 'delete_session':
      case 'delete_history_session':
        await this.context.callbacks.deleteHistorySession(content, webview);
        return true;
      case 'delete_sessions':
        await this.context.callbacks.deleteHistorySessions(content, webview);
        return true;
      case 'export_session':
        this.context.callbacks.exportHistorySession(content, webview);
        return true;
      case 'update_title':
      case 'update_history_title':
        if (!await this.context.callbacks.updateHistoryTitle(content, webview)) reply?.(false, 'stale_history');
        return true;
      case 'delete_title':
        this.context.callbacks.deleteHistoryTitle(content, webview);
        return true;
      case 'toggle_favorite':
      case 'toggle_favorite_session':
        this.context.callbacks.toggleFavoriteSession(content, webview);
        return true;
      case 'load_subagent_session':
        this.context.callbacks.loadSubagentSession(content, webview);
        return true;
      case 'load_subagent_statuses':
        this.context.callbacks.loadSubagentStatuses(content, webview);
        return true;
      case 'convert_to_cli_session':
        this.context.callbacks.convertToCliSession(content, webview);
        return true;
      default:
        return false;
    }
  }
}
