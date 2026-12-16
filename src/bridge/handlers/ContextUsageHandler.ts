import { BridgeContext, BridgeHandler, BridgeMessage } from '../types';

export class ContextUsageHandler implements BridgeHandler {
  readonly supportedEvents = ['get_context_usage'] as const;

  constructor(private readonly context: BridgeContext) {}

  async handle({ event, content, webview, reply }: BridgeMessage): Promise<boolean> {
    if (event !== 'get_context_usage') return false;
    if (!await this.context.callbacks.sendToBridge(event, content, webview)) reply?.(false, 'unsupported');
    return true;
  }
}
