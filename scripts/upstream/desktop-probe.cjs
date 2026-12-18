// Runs in a disposable VS Code extension test host, against the installed VSIX.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');

exports.run = async function () {
  const root = path.dirname(__dirname);
  const extension = vscode.extensions.getExtension('MossX.vscode-cc-gui');
  assert.ok(extension, 'Missing installed extension');
  assert.equal(fs.realpathSync(extension.extensionPath), fs.realpathSync(process.env.CCGUI_EXPECTED_EXTENSION));
  assert.equal(fs.realpathSync(vscode.workspace.workspaceFolders[0].uri.fsPath), path.join(root, 'P'));
  const commands = extension.packageJSON.contributes.commands;
  await extension.activate();
  const registered = new Set(await vscode.commands.getCommands(true));
  for (const { command } of commands) assert.ok(registered.has(command), command);

  if (process.env.CCGUI_TEST_CANDIDATE === 'yes') {
    assert.equal(commands.length, 16);
    assert.deepEqual(commands.filter(c => c.enablement === 'false').map(c => c.command).sort(),
      ['ccGui.generateCommitMessage', 'ccGui.runSetupWizard']);
    await vscode.commands.executeCommand('ccGui.openPanel');
    if (process.env.CCGUI_DESKTOP_UI !== '1') await vscode.commands.executeCommand('ccGui.secondaryView.focus');
    const doc = await vscode.workspace.openTextDocument(path.join(root, 'P', 'one.js'));
    const editor = await vscode.window.showTextDocument(doc);
    editor.selection = new vscode.Selection(0, 0, 1, 0);
    await vscode.commands.executeCommand('ccGui.sendSelection');
    await vscode.commands.executeCommand('ccGui.sendFilePath', doc.uri);
    await vscode.commands.executeCommand('ccGui.quickFixWithClaude',
      { uri:doc.uri, diagnostic:new vscode.Diagnostic(editor.selection, 'offline check') });
    const titleAction = extension.packageJSON.contributes.menus['editor/title']
      .find(item => item.command === 'ccGui.openChatBeside');
    await vscode.commands.executeCommand(titleAction.command);
    await new Promise((accept, reject) => {
      const subscription = vscode.window.tabGroups.onDidChangeTabs(check);
      const timeout = setTimeout(() => {
        subscription.dispose();
        reject(new Error('No chat tab beside the open file'));
      }, 15000);
      function check() {
        const side = vscode.window.tabGroups.all.find(group => group.viewColumn === vscode.ViewColumn.Two);
        const input = side?.activeTab?.input;
        if (input instanceof vscode.TabInputWebview && input.viewType.includes('ccGui.chatTab')) {
          clearTimeout(timeout);
          subscription.dispose();
          accept();
        }
      }
      check();
    });
    assert.ok(vscode.window.visibleTextEditors.some(item => item.document === doc && item.viewColumn === vscode.ViewColumn.One));
  }
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({
    host: vscode.version, node: process.versions.node, commands: commands.length, version: extension.packageJSON.version,
  }), { flag:'wx' });
  // Keep both installed Webviews alive until the UI runner closes this test window.
  if (process.env.CCGUI_DESKTOP_UI === '1') await new Promise(() => {});
};
