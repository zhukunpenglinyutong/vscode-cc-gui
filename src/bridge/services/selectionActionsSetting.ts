import * as vscode from 'vscode';

const key = 'selectionActions.enabled';
export const selectionActionsSetting = 'ccGui.' + key;

// Use the chat's host-bound folder even if the active editor belongs to a different root.
function folderUri(workspace: string) {
  return vscode.workspace.workspaceFolders?.find(({ uri }) => uri.scheme === 'file' && uri.fsPath === workspace)?.uri;
}

export function selectionActionsEnabled(resource: vscode.Uri | string) {
  const uri = typeof resource === 'string' ? folderUri(resource) : resource;
  if (!uri) return null;
  const value = vscode.workspace.getConfiguration('ccGui', uri).get<unknown>(key);
  if (value === undefined) return false;
  return typeof value === 'boolean' ? value : null;
}

export async function saveSelectionActions(workspace: string, enabled: boolean) {
  const uri = folderUri(workspace);
  if (!uri || !vscode.workspace.isTrusted) return false;
  const before = selectionActionsEnabled(uri);
  if (before === null) return false;
  if (before === enabled) return true;
  const target = vscode.workspace.workspaceFile ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace;
  await vscode.workspace.getConfiguration('ccGui', uri).update(key, enabled, target);
  return selectionActionsEnabled(workspace) === enabled;
}
