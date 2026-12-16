import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { pageBootstrap } from './bridge/pageBootstrap';
import { BridgeServer } from './bridge';
import type { SessionTemplate } from './sessionTemplate';
import { clampTitle, resolveTabTitle } from './panelHelpers';

/**
 * User-installed DSH agent preset ids under <dshHome>/.agent-presets/<id>/.
 * dshHome is `${DSH_HOME:-$HOME/.dsh}` — the same root the `dsh-agent-presets`
 * plugin scans. A directory counts as a preset when it ships an
 * `agent.cordis.yml` composition. Mirrors ai-bridge preset-overlay.js.
 */
function discoverUserDshPresetIds(): string[] {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const root = path.join(dshHome, '.agent-presets');
  const ids: string[] = [];
  try {
    for (const dirent of fs.readdirSync(root, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      try {
        if (fs.existsSync(path.join(root, dirent.name, 'agent.cordis.yml'))) {
          ids.push(dirent.name);
        }
      } catch {
        // Unreadable subdir — skip.
      }
    }
  } catch {
    // Root missing or unreadable — no user presets.
  }
  return ids.sort();
}

export class CcGuiPanel implements vscode.WebviewViewProvider {
  /** Primary/secondary sidebar webviews (left Activity Bar + right Secondary Side Bar). */
  private readonly _sidebarViews = new Set<vscode.WebviewView>();
  private readonly _sidebarDisposables = new Map<vscode.WebviewView, vscode.Disposable[]>();
  private _activeWebview?: vscode.Webview;
  private _activePanel?: vscode.WebviewPanel;
  private _tabCounter = 0;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly bridge: BridgeServer
  ) {
    bridge.onCreateTab(() => {
      this.openChatTab();
    });
  }

  resolveWebviewView(webviewView: vscode.WebviewView) {
    // Support both left and right entries without tearing down the other.
    const previous = this._sidebarDisposables.get(webviewView);
    previous?.forEach((disposable) => disposable.dispose());

    this._configureWebview(webviewView.webview);
    const disposables = this._bindWebview(webviewView.webview);
    webviewView.webview.html = this._getHtml(webviewView.webview);
    disposables.push(
      webviewView.onDidChangeVisibility(() => {
        if (webviewView.visible) {
          this._activateWebview(webviewView.webview);
        }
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

  openChatTab(title?: string, template?: SessionTemplate): void {
    // Prefer the same editor group as the current chat panel so "+" opens a
    // native stacked tab (like Claude Code / editor tabs), not a side-by-side
    // split. Fall back to Active when the first tab is opened from the sidebar.
    const viewColumn = this._activePanel?.viewColumn ?? vscode.ViewColumn.Active;
    const panel = vscode.window.createWebviewPanel(
      'ccGui.chatTab',
      this._tabTitle(title),
      { viewColumn, preserveFocus: false },
      { ...this._webviewOptions(), retainContextWhenHidden: true }
    );
    panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'media', 'icon-small.svg');
    const initialTitle = panel.title;
    this.bridge.registerWebview(panel.webview, template, title => { panel.title = clampTitle(title || initialTitle); });
    const messageDisposables = this._bindWebview(panel.webview, panel);
    panel.webview.html = this._getHtml(panel.webview, template);
    const viewStateDisposable = panel.onDidChangeViewState((event) => {
      if (event.webviewPanel.active) {
        this._activateWebview(panel.webview, panel);
      }
    });
    const disposeDisposable = panel.onDidDispose(() => {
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

  private _getHtml(webview: vscode.Webview, template?: SessionTemplate): string {
    const panelId = this.bridge.registerWebview(webview, template);
    const indexPath = path.join(this.context.extensionPath, 'webview', 'dist', 'index.html');
    if (!fs.existsSync(indexPath)) {
      return this._getLoadingHtml();
    }

    let html = fs.readFileSync(indexPath, 'utf8');

    // Replace relative asset paths with VSCode webview URIs
    const distUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, 'webview', 'dist')
    ).toString();
    html = html.replace(/(?:src|href)="\.\/assets\//g, (m) => {
      const attr = m.startsWith('src') ? 'src' : 'href';
      return `${attr}="${distUri}/assets/`;
    });

    // Remove type="module" and crossorigin; add defer to external scripts so DOM is ready
    html = html.replace(/<(script|link)\b([^>]*)>/g, (match, tag, attrs) => {
      let cleaned = attrs
        .replace(/\s*type="module"/g, '')
        .replace(/\s*crossorigin(?:="[^"]*")?/g, '')
        .trim();
      if (tag === 'script' && /src=/.test(cleaned) && !/defer/.test(cleaned)) {
        cleaned += ' defer';
      }
      return cleaned ? `<${tag} ${cleaned}>` : `<${tag}>`;
    });

    // Replace the restrictive CSP (designed for JCEF) with one that works in VSCode webview
    html = html.replace(
      /<meta http-equiv="Content-Security-Policy"[^>]*>/,
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' ${webview.cspSource}; style-src 'unsafe-inline' ${webview.cspSource}; img-src ${webview.cspSource} data: https: blob:; font-src ${webview.cspSource} data:; connect-src https: wss: http://localhost:* ws://localhost:*;">`
    );

    // Seed language before app JS so i18n can follow VS Code locale on first paint
    const languageConfig = this.bridge.getLanguageConfig();
    const languageSeed = JSON.stringify(languageConfig).replace(/</g, '\\u003c');

    // User-installed DSH agent presets (scanned from the same root the
    // dsh-agent-presets plugin uses), seeded before the frontend bundle starts.
    const dshPresetSeed = JSON.stringify(discoverUserDshPresetIds()).replace(/</g, '\\u003c');

    const templateSeed = JSON.stringify(template ? {
      provider: template.provider, model: template.model,
      permissionMode: template.permissionMode, reasoningEffort: template.reasoningEffort,
    } : null).replace(/</g, '\\u003c');

    // Inject VSCode bridge before </head>
    const bridgeScript = `
    <script>
      (function() {
        // Host language (manual override or vscode.env.language) — read by i18n before React mounts
        window.__pendingLanguageConfig = ${languageSeed};
        // User-installed DSH agent preset ids discovered from the DSH home
        window.__INITIAL_DSH_PRESETS__ = ${dshPresetSeed};

        window.__CCGUI_SESSION_TEMPLATE__ = ${templateSeed};
        window.__CCGUI_DRAFT_CACHE_KEY__ = ${JSON.stringify(panelId)};
${pageBootstrap}
      })();
    </script>`;

    html = html.replace('</head>', bridgeScript + '</head>');
    return html;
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
