import type * as vscode from 'vscode';
import type { BridgeHandler, BridgeMessage } from '../types';
import type { PermissionIpcService } from '../services/PermissionIpcService';

export class PermissionHandler implements BridgeHandler {
  readonly supportedEvents = [
    'permission_decision',
    'ask_user_question_response',
    'plan_approval_response',
    'dialog_delivery_ack',
  ] as const;

  constructor(
    private readonly permissionIpc: PermissionIpcService,
    private readonly onPlanApproved: (webview: vscode.Webview, mode: string) => void,
  ) {}

  handle({ event, content, webview, reply }: BridgeMessage): boolean {
    if (event === 'dialog_delivery_ack') {
      this.permissionIpc.handleDialogDeliveryAck(webview, content);
      return true;
    }
    const kind = event === 'permission_decision' ? 'permission'
      : event === 'ask_user_question_response' ? 'askUserQuestion'
      : event === 'plan_approval_response' ? 'planApproval' : undefined;
    if (!kind) return false;

    const decision = this.permissionIpc.decide(webview, kind, content);
    if (!decision) reply?.(false, 'dialog_unavailable');
    if (decision?.approvedMode) this.onPlanApproved(webview, decision.approvedMode);
    return true;
  }
}
