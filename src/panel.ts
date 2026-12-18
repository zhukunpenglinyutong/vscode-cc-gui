import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { webviewHtml } from './bridge/webviewHtml';
import { offerChatRecovery, registerChatSurface } from './bridge/services/ChatNotifications';
import { chatDisplay } from './bridge/services/ChatPreferences';
import { BridgeServer } from './bridge';
import type { SessionTemplate } from './sessionTemplate';
import { clampTitle, resolveTabTitle } from './panelHelpers';

interface TabOptions {
  template?: SessionTemplate;
  source?: vscode.Webview;
  state?: unknown;
  reopen?: boolean;
}

export class CcGuiPanel implements vscode.WebviewViewProvider {
  /** Primary/secondary sidebar webviews (left Activity Bar + right Secondary Side Bar). */
  private readonly _sidebarViews = new Set<vscode.WebviewView>();
  private readonly _secondaryTabs = new Set<vscode.WebviewPanel>();
  private readonly _sidebarDisposables = new Map<vscode.WebviewView, vscode.Disposable[]>();
  private _activeWebview?: vscode.Webview;
  private _activePanel?: vscode.WebviewPanel;
  private _tabCounter = 0;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly bridge: BridgeServer
  ) {
    if (vscode.window?.registerWebviewPanelSerializer) {
      context.subscriptions.push(vscode.window.registerWebviewPanelSerializer('ccGui.chatTab', {
        deserializeWebviewPanel: async (panel, state: unknown) => {
          this._configureWebview(panel.webview);
          this._bindTab(panel, { state });
        },
      }));
    }
    bridge.onCreateTab(source => {
      const secondary = Array.from(this._sidebarViews).some(view =>
        view.viewType === 'ccGui.secondaryView' && this.bridge.capturePage(view.webview) === source);
      this._createTab({ source }, undefined, secondary);
    });
  }

  resolveWebviewView(webviewView: vscode.WebviewView, context?: vscode.WebviewViewResolveContext<unknown>) {
    // Support both left and right entries without tearing down the other.
    const previous = this._sidebarDisposables.get(webviewView);
    previous?.forEach((disposable) => disposable.dispose());

    const { webview } = webviewView;
    this._configureWebview(webview);
    const disposables = this._bindWebview(webview);
    webview.html = this._getHtml(webview, undefined, context?.state);
    disposables.push(
      registerChatSurface(webview, this.context.globalState, {
        current: () => this.bridge.capturePage(webview),
        show: () => webviewView.show(false),
        label: () => webviewView.viewType === 'ccGui.secondaryView' ? 'CC GUI · Secondary Side Bar' : 'CC GUI · Primary Side Bar',
      }),
      webviewView.onDidChangeVisibility(() => {
        if (webviewView.visible) {
          this._activateWebview(webview);
        } else this.bridge.hideWebview(webview);
      }),
      webviewView.onDidDispose(() => {
        this._disposeSidebarView(webviewView, webview);
      })
    );

    this._sidebarViews.add(webviewView);
    this._sidebarDisposables.set(webviewView, disposables);
    this._activateWebview(webview);
  }

  private _disposeSidebarView(webviewView: vscode.WebviewView, webview: vscode.Webview): void {
    const disposables = this._sidebarDisposables.get(webviewView);
    disposables?.forEach((disposable) => disposable.dispose());
    this._sidebarDisposables.delete(webviewView);
    this._sidebarViews.delete(webviewView);
    this._unregister(webview);
  }

  private _unregister(webview: vscode.Webview) {
    const interrupted = this.bridge.unregisterWebview(webview);
    if (this._activeWebview === webview) {
      this._activeWebview = this._visibleSidebarWebview();
      this._activePanel = undefined;
      if (this._activeWebview) {
        this.bridge.setWebview(this._activeWebview);
      }
    }
    return interrupted;
  }

  private _visibleSidebarWebview(): vscode.Webview | undefined {
    for (const view of this._sidebarViews) {
      if (view.visible) return view.webview;
    }
    return undefined;
  }

  openChatTab(title?: string, template?: SessionTemplate, source = this._activeWebview): void {
    if (template && template.provider !== 'claude') {
      void vscode.window.showWarningMessage('Choose a Claude template for this preview.');
      return;
    }
    this._createTab({ template, source }, title);
  }

  private _createTab(options: TabOptions, title?: string, secondary = false) {
    // Sidebar views cannot host editor tabs. Reuse the live group even after a tab moves.
    const viewColumn = secondary
      ? Array.from(this._secondaryTabs).find(tab => tab.viewColumn !== undefined)?.viewColumn ?? vscode.ViewColumn.Beside
      : this._activePanel?.viewColumn ?? vscode.ViewColumn.Active;
    const panel = vscode.window.createWebviewPanel(
      'ccGui.chatTab',
      this._tabTitle(title),
      { viewColumn, preserveFocus: false },
      { ...this._webviewOptions(), retainContextWhenHidden: true }
    );
    if (secondary) this._secondaryTabs.add(panel);
    this._bindTab(panel, options);
  }

  private _bindTab(panel: vscode.WebviewPanel, { template, state, source, reopen }: TabOptions) {
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon-small.svg');
    // VS Code invalidates panel getters before firing onDidDispose.
    const { webview } = panel;
    const initialTitle = panel.title;
    this.bridge.registerWebview(webview, template, title => { panel.title = clampTitle(title || initialTitle); }, source);
    const messageDisposables = this._bindWebview(webview, panel);
    messageDisposables.push(registerChatSurface(webview, this.context.globalState, {
      current: () => this.bridge.capturePage(webview),
      show: () => panel.reveal(panel.viewColumn, false),
      label: () => panel.title,
    }));
    webview.html = this._getHtml(webview, template, state, reopen);
    const viewStateDisposable = panel.onDidChangeViewState((event) => {
      if (!event.webviewPanel.visible) this.bridge.hideWebview(webview);
      if (event.webviewPanel.active) {
        this._activateWebview(webview, panel);
      }
    });
    const disposeDisposable = panel.onDidDispose(() => {
      this._secondaryTabs.delete(panel);
      messageDisposables.forEach((disposable) => disposable.dispose());
      viewStateDisposable.dispose();
      disposeDisposable.dispose();
      const interrupted = this._unregister(webview);
      if (interrupted) void offerChatRecovery(interrupted, this.bridge.getLanguageConfig().language, () => {
        const state = this.bridge.reopenChat(interrupted);
        if (!state) return false;
        if (state !== 'revealed') this._createTab({ state, reopen: true });
        return true;
      });
    });

    this._activateWebview(webview, panel);
  }

  async renameActiveChatTab(): Promise<void> {
    const panel = this._activePanel;
    if (!panel) {
      vscode.window.showInformationMessage('Activate a CC GUI chat tab first');
      return;
    }

    const target = this.bridge.capturePage(panel.webview);
    if (!target) return;
    const title = await vscode.window.showInputBox({
      title: 'Rename Chat Tab',
      prompt: 'Tab title',
      value: panel.title,
      ignoreFocusOut: true,
      validateInput: (value) => value.trim() ? undefined : 'Tab title is required',
    });
    const trimmed = title?.trim();
    if (trimmed) {
      this.bridge.renameTab(target, clampTitle(trimmed));
    }
  }

  private _bindWebview(webview: vscode.Webview, panel?: vscode.WebviewPanel): vscode.Disposable[] {
    return [
      webview.onDidReceiveMessage((message) => {
        if (this.bridge.isFocusEvent(webview, message)) {
          this._activateWebview(webview, panel);
          return;
        }
        void this.bridge.handleWebviewMessage(message, webview);
      }),
    ];
  }

  private _configureWebview(webview: vscode.Webview): void {
    webview.options = this._webviewOptions();
  }

  private _webviewOptions(): vscode.WebviewOptions {
    return {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'dist'),
        vscode.Uri.joinPath(this.context.extensionUri, 'media'),
      ],
    };
  }

  private _activateWebview(webview: vscode.Webview, panel?: vscode.WebviewPanel): void {
    // Focusing a registered panel must not replace its live binding.
    this.bridge.registerWebview(webview);
    if (this._activeWebview === webview) {
      if (panel) {
        this._activePanel = panel;
      }
      return;
    }
    this._activeWebview = webview;
    this._activePanel = panel;
    this.bridge.setWebview(webview);
  }

  private _tabTitle(title?: string): string {
    if (!title?.trim()) {
      this._tabCounter += 1;
    }
    return resolveTabTitle(title, this._tabCounter);
  }

  private _getHtml(webview: vscode.Webview, template?: SessionTemplate, state?: unknown, reopen = false): string {
    const panelId = this.bridge.registerWebview(webview, template);
    if (state && !template) this.bridge.restorePage(webview, state, reopen);
    const indexPath = path.join(this.context.extensionPath, 'webview', 'dist', 'index.html');
    if (!fs.existsSync(indexPath)) {
      return this._getLoadingHtml();
    }

    const uri = webview.asWebviewUri(vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'dist'));
    const kind = vscode.window?.activeColorTheme?.kind;
    return webviewHtml(fs.readFileSync(indexPath, 'utf8'), uri.toString(), webview.cspSource, {
      display: this.context.globalState && chatDisplay(this.context.globalState),
      panelId, template, provider: this.bridge.getActiveProvider(webview),
      ultracode: this.bridge.supportsUltracode?.(), language: this.bridge.getLanguageConfig(),
      dark: kind !== vscode.ColorThemeKind?.Light && kind !== vscode.ColorThemeKind?.HighContrastLight,
    });
  }

  private _getLoadingHtml(): string {
    return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <style>
    body { display:flex; align-items:center; justify-content:center; height:100vh; margin:0;
           font-family: var(--vscode-font-family); color: var(--vscode-foreground);
           background: var(--vscode-sideBar-background); }
    .msg { text-align:center; opacity:0.6; }
  </style>
</head>
<body>
  <div class="msg">
    <p>Building webview...</p>
    <p style="font-size:12px">Run: npm run build:webview</p>
  </div>
</body>
</html>`;
  }
}
