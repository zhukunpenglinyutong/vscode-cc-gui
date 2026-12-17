import { BridgeContext, BridgeHandler, BridgeMessage } from '../types';
import { chatDisplay } from '../services/ChatPreferences';

export class WindowEventHandler implements BridgeHandler {
  readonly supportedEvents = [
    'frontend_ready',
    'sync_loading_state',
    'sync_completion_title',
    'history_dom_committed',
    'history_render_complete',
    'create_new_session',
    'create_new_tab',
    'tab_loading_changed',
    'tab_status_changed',
    'refresh_slash_commands',
  ] as const;

  constructor(private readonly context: BridgeContext) {}

  async handle({ event, content, webview, reply }: BridgeMessage): Promise<boolean> {
    switch (event) {
      case 'sync_loading_state':
      case 'sync_completion_title':
      case 'history_dom_committed':
      case 'history_render_complete':
        if (!this.context.callbacks.pageStatus(event, content, webview)) reply?.(false, 'stale_status');
        return true;
      case 'frontend_ready':
        this.context.callbacks.frontendReady(webview);
        // Reload Webviews reuses the original HTML, including its display seed.
        void webview.postMessage({ type:'chat_display', ...chatDisplay(this.context.extensionContext.globalState) });
        return true;
      case 'create_new_session':
        await this.context.callbacks.transition(content, false, webview, reply);
        return true;
      case 'create_new_tab':
        this.context.callbacks.createNewTab(webview);
        return true;
      case 'tab_loading_changed':
        this.context.callbacks.tabLoadingChanged(content, webview);
        return true;
      case 'tab_status_changed':
        this.context.callbacks.tabStatusChanged(content, webview);
        return true;
      case 'refresh_slash_commands':
        this.context.callbacks.refreshSlashCommands(webview);
        return true;
      default:
        return false;
    }
  }
}
