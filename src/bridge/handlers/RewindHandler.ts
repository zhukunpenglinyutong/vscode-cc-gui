import { BridgeContext, BridgeHandler, BridgeMessage } from '../types';

export class RewindHandler implements BridgeHandler {
  readonly supportedEvents = ['rewind_files'] as const;

  constructor(private readonly context: BridgeContext) {}

  async handle({ event, content, webview, reply }: BridgeMessage): Promise<boolean> {
    if (event !== 'rewind_files') return false;
    if (!await this.context.callbacks.sendToBridge(event, content, webview)) reply?.(false, 'unsupported');
    return true;
  }
}
