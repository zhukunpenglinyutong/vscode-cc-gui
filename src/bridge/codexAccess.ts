// Suggest Mode forces read-only. Auto Edit honors the sandbox while keeping user approval on request.
export const defaultCodexAccess = Object.freeze({
  permissionMode: 'acceptEdits',
  collaborationMode: 'default',
  approvalPreset: 'request',
  sandboxSelection: 'danger-full-access',
  sandboxSource: 'default',
});
