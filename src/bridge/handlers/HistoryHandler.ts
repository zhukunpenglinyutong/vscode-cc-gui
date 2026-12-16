import { BridgeContext, BridgeHandler, BridgeMessage } from '../types';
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
