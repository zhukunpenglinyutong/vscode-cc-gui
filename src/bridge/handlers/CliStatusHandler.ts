import { probeCodex } from '../../codexCliIntegrity';
import type { BridgeContext, BridgeHandler, BridgeMessage } from '../types';
import { callWindowFunction } from './helpers';
import { CLI_TOOL_DEFINITIONS } from '../../cli/cliTools';
import { probeCli } from '../../cli/cliProbe';
import { NodeDetector } from '../../nodeDetector';

export class CliStatusHandler implements BridgeHandler {
  readonly supportedEvents = ['get_cli_status'] as const;
  constructor(private readonly context: BridgeContext) {}

  async handle({ event, webview, content }: BridgeMessage): Promise<boolean> {
    if (event !== 'get_cli_status') return false;
    const context = this.context.extensionContext;
    const node = NodeDetector.find(context);
    const [statuses, native] = await Promise.all([
      Promise.all(CLI_TOOL_DEFINITIONS.map(tool => probeCli(tool.id, node ?? '', context.extensionPath))),
      content === 'catalog' ? probeCodex(context.extensionPath, node) : undefined,
    ]);
    const catalog = Object.fromEntries(statuses.map(status => [status.id, status]));
    const codex = native && { id: 'codex', binaryName: 'codex', name: 'Codex CLI',
      installed: native.status === 'ready', version: native.version, path: native.command?.at(-1) };
    callWindowFunction(webview, 'updateCliStatus', { ...catalog, codex });
    return true;
  }
}
