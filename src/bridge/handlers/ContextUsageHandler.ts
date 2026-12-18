import { BridgeContext, BridgeHandler, BridgeMessage } from '../types';
import { requestObject } from '../services/chatRequest';
import { contextDialogId, contextFailure } from '../services/ContextUsage';

export function rejectContextUsage({ content, webview }: BridgeMessage) {
  const id = requestObject(content)?.requestId;
  if (contextDialogId(id)) contextFailure(webview, id);
}

export class ContextUsageHandler implements BridgeHandler {
  readonly supportedEvents = ['get_context_usage'] as const;

  constructor(private readonly context: BridgeContext) {}

  async handle(message: BridgeMessage): Promise<boolean> {
    const { event, content, webview, reply } = message;
    if (event !== 'get_context_usage') return false;
    if (!await this.context.callbacks.sendToBridge(event, content, webview)) {
      rejectContextUsage(message);
      reply?.(false, 'unsupported');
    }
    return true;
  }
}
