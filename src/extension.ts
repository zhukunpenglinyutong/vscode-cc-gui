import * as vscode from 'vscode';
import { CcGuiPanel } from './panel';
import { BridgeServer } from './bridge';
import { ClaudeQuickFixProvider, QuickFixCommandArgs } from './quickFix';
import { buildQuickFixPrompt, collectQuickFixActions } from './quickFixPrompt';
import { SessionTemplateService } from './sessionTemplate';


export function activate(context: vscode.ExtensionContext) {
  const bridge = new BridgeServer(context, true);
  const panel = new CcGuiPanel(context, bridge);
  const sessionTemplates = new SessionTemplateService(context, bridge, panel, true);
  context.subscriptions.push(bridge);

  const unavailable = () => vscode.window.showWarningMessage('This command is disabled in the Claude preview.');

  const webviewViewOptions = { webviewOptions: { retainContextWhenHidden: true } };
  context.subscriptions.push(
    // Left Activity Bar
    vscode.window.registerWebviewViewProvider('ccGui.mainView', panel, webviewViewOptions),
    // Right Secondary Side Bar
    vscode.window.registerWebviewViewProvider('ccGui.secondaryView', panel, webviewViewOptions)
  );

  // Register Quick Fix Code Action provider
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      { scheme: 'file' },
      new ClaudeQuickFixProvider(bridge),
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
    )
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('ccGui.openPanel', async () => {
      // Focus primary Activity Bar webview (left sidebar).
      await vscode.commands.executeCommand('ccGui.mainView.focus');
    }),

    vscode.commands.registerCommand('ccGui.openChatBeside', async () => {
      // Before 1.106, VS Code puts views from unknown containers in Explorer.
      const [major, minor] = vscode.version.split('.').map(Number);
      const supportsSecondary = major > 1 || (major === 1 && minor >= 106);
      try {
        await vscode.commands.executeCommand(supportsSecondary ? 'ccGui.secondaryView.focus' : 'ccGui.mainView.focus');
      } catch {
        throw new Error('Could not open the CC GUI side bar. Try the CC GUI icon in the Activity Bar.');
      }
    }),

    vscode.commands.registerCommand('ccGui.newSession', () => {
      panel.openChatTab();
    }),

    vscode.commands.registerCommand('ccGui.renameActiveChatTab', async () => {
      await panel.renameActiveChatTab();
    }),

    vscode.commands.registerCommand('ccGui.openDevTools', async () => {
      // Same gate as view/title visibility: only when debug log is enabled.
      const enabled =
        vscode.workspace.getConfiguration('ccGui').get<boolean>('enableDebugLog') === true;
      if (!enabled) {
        void vscode.window.showInformationMessage(
          'Enable “CC GUI: Enable Debug Log” in settings to open Webview Developer Tools.'
        );
        return;
      }
      try {
        await vscode.commands.executeCommand('workbench.action.webview.openDeveloperTools');
      } catch {
        await vscode.commands.executeCommand('workbench.action.toggleDevTools');
      }
    }),

    vscode.commands.registerCommand('ccGui.hidePanel', async () => {
      await vscode.commands.executeCommand('workbench.action.closeSidebar');
    }),

    vscode.commands.registerCommand('ccGui.reviewMarkdownSelection', () => bridge.reviews.comment()),
    vscode.commands.registerCommand('ccGui.exportMarkdownReview', () => bridge.reviews.exportDraft()),

    vscode.commands.registerCommand('ccGui.sendSelection', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      if (editor.selection.isEmpty) {
        await vscode.commands.executeCommand('ccGui.mainView.focus');
        return;
      }
      await bridge.insertIntoChat(buildSelectionReference(editor));
    }),

    vscode.commands.registerCommand('ccGui.copySelectionReference', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor || editor.selection.isEmpty) return;
      const reference = buildSelectionReference(editor);
      await vscode.env.clipboard.writeText(reference);
      vscode.window.showInformationMessage('AI reference copied');
    }),

    vscode.commands.registerCommand('ccGui.sendFilePath', async (...args: unknown[]) => {
      const filePaths = resolveCommandFilePaths(args);
      if (filePaths.length === 0) {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document.uri.scheme !== 'file') return;
        filePaths.push(editor.document.uri.fsPath);
      }
      await bridge.insertIntoChat(filePaths.map((filePath) => `@${filePath}`).join(' '));
    }),

    vscode.commands.registerCommand('ccGui.generateCommitMessage', unavailable),
    vscode.commands.registerCommand('ccGui.runSetupWizard', unavailable),

    vscode.commands.registerCommand('ccGui.quickFixWithClaude', async (input?: vscode.Diagnostic | QuickFixCommandArgs) => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const targetUri = input && 'uri' in input ? input.uri : editor.document.uri;
      const document = targetUri.toString() === editor.document.uri.toString()
        ? editor.document
        : await vscode.workspace.openTextDocument(targetUri);
      const targetEditor = targetUri.toString() === editor.document.uri.toString() ? editor : undefined;
      const diag = input instanceof vscode.Diagnostic
        ? input
        : input && 'diagnostic' in input
          ? input.diagnostic
          : vscode.languages.getDiagnostics(targetUri)[0];
      if (!diag) return;

      const availableActions = await collectQuickFixActions(document, diag);
      const prompt = buildQuickFixPrompt(document, diag, targetEditor, availableActions);
      await bridge.insertIntoChat(prompt);
    }),

    vscode.commands.registerCommand('ccGui.saveSessionTemplate', async () => {
      await sessionTemplates.saveCurrentSessionAsTemplate();
    }),

    vscode.commands.registerCommand('ccGui.createSessionFromTemplate', async () => {
      await sessionTemplates.createSessionFromTemplate();
    })
  );
}

export function deactivate() {}

function buildSelectionReference(editor: vscode.TextEditor): string {
  const filePath = editor.document.uri.fsPath;
  const startLine = editor.selection.start.line + 1;
  let endLine = editor.selection.end.line + 1;
  if (endLine > startLine && editor.selection.end.character === 0) {
    endLine -= 1;
  }
  return startLine === endLine
    ? `@${filePath}#L${startLine}`
    : `@${filePath}#L${startLine}-${endLine}`;
}

function resolveCommandFilePaths(args: unknown[]): string[] {
  const paths: string[] = [];
  const add = (value: unknown) => {
    if (value instanceof vscode.Uri && value.scheme === 'file') {
      paths.push(value.fsPath);
    }
  };

  add(args[0]);
  const uriList = args.find(Array.isArray);
  if (Array.isArray(uriList)) {
    for (const item of uriList) {
      add(item);
    }
  }
  return Array.from(new Set(paths));
}
