import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { webviewHtml } from './bridge/webviewHtml';
import { registerChatSurface } from './bridge/services/ChatNotifications';
import { chatDisplay } from './bridge/services/ChatPreferences';
import { BridgeServer } from './bridge';
import type { SessionTemplate } from './sessionTemplate';
import { clampTitle, resolveTabTitle } from './panelHelpers';

export class CcGuiPanel implements vscode.WebviewViewProvider {
  /** Primary/secondary sidebar webviews (left Activity Bar + right Secondary Side Bar). */
  private readonly _sidebarViews = new Set<vscode.WebviewView>();
  private readonly _sidebarDisposables = new Map<vscode.WebviewView, vscode.Disposable[]>();
  private _activeWebview?: vscode.Webview;
  private _activePanel?: vscode.WebviewPanel;
  private _sidePanel?: vscode.WebviewPanel;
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
    bridge.onCreateTab(source => this.openChatTab(undefined, undefined, source));
  }

  resolveWebviewView(webviewView: vscode.WebviewView, context?: vscode.WebviewViewResolveContext<unknown>) {
    // Support both left and right entries without tearing down the other.
    const previous = this._sidebarDisposables.get(webviewView);
    previous?.forEach((disposable) => disposable.dispose());

    this._configureWebview(webviewView.webview);
    const disposables = this._bindWebview(webviewView.webview);
    webviewView.webview.html = this._getHtml(webviewView.webview, undefined, context?.state);
    disposables.push(
      registerChatSurface(webviewView.webview, this.context.globalState, {
        current: () => this.bridge.capturePage(webviewView.webview),
        show: () => webviewView.show(false),
        label: () => webviewView.viewType === 'ccGui.secondaryView' ? 'CC GUI · Secondary Side Bar' : 'CC GUI · Primary Side Bar',
      }),
      webviewView.onDidChangeVisibility(() => {
        if (webviewView.visible) {
          this._activateWebview(webviewView.webview);
        } else this.bridge.hideWebview(webviewView.webview);
      }),
      webviewView.onDidDispose(() => {
        this._disposeSidebarView(webviewView);
      })
    );

    this._sidebarViews.add(webviewView);
    this._sidebarDisposables.set(webviewView, disposables);
    this._activateWebview(webviewView.webview);
  }

  private _disposeSidebarView(webviewView: vscode.WebviewView): void {
    const disposables = this._sidebarDisposables.get(webviewView);
    disposables?.forEach((disposable) => disposable.dispose());
    this._sidebarDisposables.delete(webviewView);
    this._sidebarViews.delete(webviewView);
    this.bridge.unregisterWebview(webviewView.webview);

    if (this._activeWebview === webviewView.webview) {
      this._activeWebview = this._visibleSidebarWebview();
      this._activePanel = undefined;
      if (this._activeWebview) {
        this.bridge.setWebview(this._activeWebview);
      }
    }
  }

  private _visibleSidebarWebview(): vscode.Webview | undefined {
    for (const view of this._sidebarViews) {
      if (view.visible) return view.webview;
    }
    return undefined;
  }

  openChatBeside(): void {
    if (this._sidePanel) {
      // Joining groups can leave the side chat in the first column with the user's files.
      const column = this._sidePanel.viewColumn;
      this._sidePanel.reveal(column === vscode.ViewColumn.One ? vscode.ViewColumn.Beside : column, false);
      return;
    }
    this._sidePanel = this._createChatTab(vscode.ViewColumn.Beside, this._activeWebview);
  }

  openChatTab(title?: string, template?: SessionTemplate, source = this._activeWebview): void {
    if (template && template.provider !== 'claude') {
      void vscode.window.showWarningMessage('Choose a Claude template for this preview.');
      return;
    }
    const viewColumn = this._activePanel?.viewColumn ?? vscode.ViewColumn.Active;
    this._createChatTab(viewColumn, source, title, template);
  }

  private _createChatTab(
    viewColumn: vscode.ViewColumn, source?: vscode.Webview, title?: string, template?: SessionTemplate
  ): vscode.WebviewPanel {
    const panel = vscode.window.createWebviewPanel(
      'ccGui.chatTab',
      this._tabTitle(title),
      { viewColumn, preserveFocus: false },
      { ...this._webviewOptions(), retainContextWhenHidden: true }
    );
    this._bindTab(panel, { template, source });
    return panel;
  }

  private _bindTab(panel: vscode.WebviewPanel, { template, state, source }: {
    template?: SessionTemplate; state?: unknown; source?: vscode.Webview;
  }) {
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon-small.svg');
    const initialTitle = panel.title;
    this.bridge.registerWebview(panel.webview, template, title => { panel.title = clampTitle(title || initialTitle); }, source);
    const messageDisposables = this._bindWebview(panel.webview, panel);
    messageDisposables.push(registerChatSurface(panel.webview, this.context.globalState, {
      current: () => this.bridge.capturePage(panel.webview),
      show: () => panel.reveal(panel.viewColumn, false),
      label: () => panel.title,
    }));
    panel.webview.html = this._getHtml(panel.webview, template, state);
    const viewStateDisposable = panel.onDidChangeViewState((event) => {
      if (!event.webviewPanel.visible) this.bridge.hideWebview(panel.webview);
      if (event.webviewPanel.active) {
        this._activateWebview(panel.webview, panel);
      }
    });
    const disposeDisposable = panel.onDidDispose(() => {
      if (this._sidePanel === panel) this._sidePanel = undefined;
      messageDisposables.forEach((disposable) => disposable.dispose());
      viewStateDisposable.dispose();
      disposeDisposable.dispose();
      this.bridge.unregisterWebview(panel.webview);
      if (this._activeWebview === panel.webview) {
        this._activeWebview = this._visibleSidebarWebview();
        this._activePanel = undefined;
        if (this._activeWebview) {
          this.bridge.setWebview(this._activeWebview);
        }
      }
    });

    this._activateWebview(panel.webview, panel);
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

  private _getHtml(webview: vscode.Webview, template?: SessionTemplate, state?: unknown): string {
    const panelId = this.bridge.registerWebview(webview, template);
    if (state && !template) this.bridge.restorePage(webview, state);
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
