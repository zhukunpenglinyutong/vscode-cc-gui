import { BridgeHandler, BridgeMessage } from '../types';
import { BridgeContext } from '../types';

export class SessionHandler implements BridgeHandler {
  readonly supportedEvents = [
    'steerCapabilitiesRequest',
    'steer_message',
    'send_message',
    'send_message_with_attachments',
    'preconnect',
    'abort',
    'reset_runtime',
    'heartbeat',
    'interrupt_session',
    'restart_session',
  ] as const;

  constructor(private readonly context: BridgeContext) {}

  async handle(message: BridgeMessage): Promise<boolean> {
    const { event, content, webview, reply } = message;
    const command = event === 'interrupt_session' ? 'abort' : event === 'restart_session' ? 'reset_runtime' : event;
    const accepted = await this.context.callbacks.sendToBridge(command, content, webview, message);
    if (!accepted) reply?.(false, 'not_accepted');
    return true;
  }
}
