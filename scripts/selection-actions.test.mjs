import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadHost } from './test/load-host.mjs';
import manifest from '../package.json' with { type: 'json' };

test('selection CodeLens is opt-in', () => {
  assert.equal(manifest.contributes.configuration.properties['ccGui.selectionActions.enabled'].default, false);
});

test('selection actions only draft the unchanged selection in a trusted, enabled workspace', async () => {
  const document = { uri: { scheme: 'file', fsPath: '/project/index.ts' }, version: 1 };
  const selection = { start: { line: 1 }, end: { line: 3, character: 0 }, isEqual: other => other === selection };
  const editor = { document, selection, selections: [selection] };
  const subscribe = () => ({ dispose() {} });
  let command, provider, enabled;
  const vscode = {
    EventEmitter: class { event = subscribe; fire() {} },
    CodeLens: class { constructor(range, command) { Object.assign(this, { range, command }); } },
    Range: class {},
    languages: { registerCodeLensProvider(_, value) { provider = value; return subscribe(); } },
    commands: { registerCommand(_, action) { command = action; return subscribe(); } },
    window: { activeTextEditor: editor, onDidChangeTextEditorSelection: subscribe, onDidChangeActiveTextEditor: subscribe,
      showInputBox: async () => 'Explain' },
    workspace: { isTrusted: true, getConfiguration: () => ({ get: (_, fallback) => enabled ?? fallback }), onDidChangeConfiguration: subscribe },
    env: { language: 'en' },
  };
  const drafts = [];
  loadHost('src/selectionActions.ts', vscode).registerSelectionActions({ subscriptions: [] }, text => drafts.push(text));
  assert.deepEqual(provider.provideCodeLenses(document), []);
  enabled = 'true';
  assert.deepEqual(provider.provideCodeLenses(document), []);
  enabled = true;
  const [add, ask] = provider.provideCodeLenses(document);
  await command(...add.command.arguments);
  await command(...ask.command.arguments);
  assert.deepEqual(drafts, ['@/project/index.ts#L2-3', '@/project/index.ts#L2-3 Explain']);
  vscode.window.showInputBox = async () => { document.version++; return 'Stale'; };
  await command(...ask.command.arguments);
  await command(...add.command.arguments);
  assert.equal(drafts.length, 2);
  enabled = false;
  assert.deepEqual(provider.provideCodeLenses(document), []);
  enabled = true;
  vscode.workspace.isTrusted = false;
  assert.deepEqual(provider.provideCodeLenses(document), []);
});
