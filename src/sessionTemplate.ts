import * as vscode from 'vscode';
import type { BridgeServer } from './bridge';
import type { CcGuiPanel } from './panel';
import type { RuntimeProviderId } from './bridge/types';

export function supportsTemplates(provider: RuntimeProviderId, claudeOnly = false): boolean {
  return provider === 'claude' || (!claudeOnly && provider === 'codex');
}

export interface SessionTemplate {
  name: string;
  provider: RuntimeProviderId;
  model: string;
  permissionMode: string;
  reasoningEffort: string;
  cwd: string;
  psiContextEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

const SESSION_TEMPLATES_KEY = 'ccg.session_templates';

export class SessionTemplateService {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly bridge: BridgeServer,
    private readonly panel: CcGuiPanel,
    private readonly claudeOnly = false,
  ) {}

  async saveCurrentSessionAsTemplate(): Promise<void> {
    const provider = this.bridge.getActiveProvider();
    if (!supportsTemplates(provider, this.claudeOnly)) return this.unsupported();
    const name = (await vscode.window.showInputBox({
      title: 'Save Session Template',
      prompt: 'Template name',
      ignoreFocusOut: true,
      validateInput: (value) => value.trim() ? undefined : 'Template name is required',
    }))?.trim();
    if (!name) return;

    const templates = this.getAllTemplates();
    // Hidden templates stay available to the full extension after rollback.
    if (templates.some(item => item.name === name && !supportsTemplates(item.provider, this.claudeOnly))) {
      return this.unsupported();
    }
    if (templates.some((template) => template.name === name)) {
      const snapshot = JSON.stringify(templates);
      const overwrite = await vscode.window.showWarningMessage(
        `Template "${name}" already exists. Overwrite it?`,
        { modal: true },
        'Overwrite',
      );
      if (overwrite !== 'Overwrite') return;
      if (JSON.stringify(this.getAllTemplates()) !== snapshot) {
        void vscode.window.showWarningMessage('Session templates changed. Review the list and save again.');
        return;
      }
    }

    if (this.bridge.getActiveProvider() !== provider) {
      void vscode.window.showWarningMessage('The provider changed. Save the template again.');
      return;
    }
    const now = new Date().toISOString();
    const existing = templates.find((template) => template.name === name);
    const template: SessionTemplate = {
      name,
      provider,
      model: this.bridge.getSelectedModel(),
      permissionMode: this.bridge.getPermissionMode(),
      reasoningEffort: this.bridge.getReasoningEffort(),
      cwd: this.bridge.getEffectiveWorkingDirectory(),
      psiContextEnabled: false,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    await this.context.globalState.update(
      SESSION_TEMPLATES_KEY,
      [...templates.filter((item) => item.name !== name), template],
    );
    vscode.window.showInformationMessage(`Session template saved: ${name}`);
  }

  async createSessionFromTemplate(): Promise<void> {
    const templates = this.getAllTemplates();
    if (templates.length === 0) {
      vscode.window.showInformationMessage('No session templates saved yet');
      return;
    }

    const available = templates.filter(item => supportsTemplates(item.provider, this.claudeOnly));
    if (!available.length) return this.unsupported();
    const picked = await vscode.window.showQuickPick(
      available
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((template) => ({
          label: template.name,
          description: `${template.provider}${template.model ? ` · ${template.model}` : ''}`,
          detail: template.cwd || undefined,
          template,
        })),
      {
        title: 'Create Session From Template',
        placeHolder: 'Select a session template',
        ignoreFocusOut: true,
      },
    );
    if (!picked) return;

    if (!supportsTemplates(picked.template.provider, this.claudeOnly)) return this.unsupported();
    this.panel.openChatTab(picked.template.name, picked.template);
    vscode.window.showInformationMessage(`Created session from template: ${picked.template.name}`);
  }

  getAllTemplates(): SessionTemplate[] {
    return this.context.globalState.get<SessionTemplate[]>(SESSION_TEMPLATES_KEY, []);
  }

  private unsupported(): void {
    void vscode.window.showWarningMessage(this.claudeOnly
      ? 'This preview supports Claude templates only. Existing templates are unchanged.'
      : 'Session templates support Claude and Codex only. Your session is unchanged.');
  }
}
