import * as vscode from 'vscode';
import { randomUUID } from 'crypto';
import { selectionActionsEnabled, selectionActionsSetting } from './bridge/services/selectionActionsSetting';

export function buildSelectionReference(editor: vscode.TextEditor): string {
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

const command = '_ccGui.selectionAction';

function available(editor: vscode.TextEditor) {
  const { document, selection, selections } = editor;
  return vscode.workspace.isTrusted && document.uri.scheme === 'file' && !selection.isEmpty && selections.length === 1
    && selectionActionsEnabled(document.uri) === true;
}

export function registerSelectionActions(context: vscode.ExtensionContext, insert: (text: string) => Promise<void>) {
  const changed = new vscode.EventEmitter<void>();
  const chinese = vscode.env.language.startsWith('zh');
  let active: { id: string; editor: vscode.TextEditor; selection: vscode.Selection; version: number } | undefined;
  const refresh = () => {
    active = undefined;
    changed.fire();
  };
  const current = (id: unknown) => {
    const editor = vscode.window.activeTextEditor;
    return editor && active && active.id === id && editor === active.editor && available(editor)
      && editor.document.version === active.version && editor.selection.isEqual(active.selection);
  };
  context.subscriptions.push(changed, vscode.window.onDidChangeTextEditorSelection(refresh),
    vscode.window.onDidChangeActiveTextEditor(refresh),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration(selectionActionsSetting)) refresh();
    }),
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, {
      onDidChangeCodeLenses: changed.event,
      provideCodeLenses(document) {
        const editor = vscode.window.activeTextEditor;
        if (!editor || editor.document !== document || !available(editor)) return [];
        const { selection } = editor;
        active = { id: randomUUID(), editor, selection, version: document.version };
        const range = new vscode.Range(selection.start, selection.start);
        return [
          new vscode.CodeLens(range, { command, title: chinese ? '引用到 CC GUI' : 'Add to CC GUI', arguments: [active.id, 'add'] }),
          new vscode.CodeLens(range, { command, title: chinese ? '向 CC GUI 提问' : 'Ask CC GUI', arguments: [active.id, 'ask'] }),
        ];
      },
    }),
    vscode.commands.registerCommand(command, async (id: unknown, action: unknown) => {
      if (!active || !current(id) || (action !== 'ask' && action !== 'add')) return;
      const reference = buildSelectionReference(active.editor);
      if (action === 'add') return insert(reference);
      const question = await vscode.window.showInputBox({ prompt: chinese ? '输入问题，添加到对话草稿' : 'Add a question to the chat draft' });
      if (question?.trim() && current(id)) await insert(reference + ' ' + question.trim());
    }),
  );
}
