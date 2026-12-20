import { CODEX_MIN, codexInstalled, probeCodex } from '../../codexCliIntegrity';
import type { BridgeContext, BridgeHandler, BridgeMessage } from '../types';
import { callWindowFunction } from './helpers';
import { CLI_TOOL_DEFINITIONS } from '../../cli/cliTools';
import { probeCli } from '../../cli/cliProbe';
import { NodeDetector } from '../../nodeDetector';

export class CliStatusHandler implements BridgeHandler {
  readonly supportedEvents = ['get_cli_status'] as const;
  private readonly latest = new WeakMap<BridgeMessage['webview'], symbol>();

  constructor(private readonly context: BridgeContext) {}

  async handle({ event, webview, content }: BridgeMessage): Promise<boolean> {
    if (event !== 'get_cli_status') return false;
    // Reopening settings replaces the page callback while a previous scan may still be running.
    const scan = Symbol();
    this.latest.set(webview, scan);
    try {
      const catalog = await this.scan(content === 'catalog');
      if (this.latest.get(webview) === scan) callWindowFunction(webview, 'updateCliStatus', catalog);
      return true;
    } finally {
      if (this.latest.get(webview) === scan) this.latest.delete(webview);
    }
  }

  private async scan(includeCodex: boolean) {
    const context = this.context.extensionContext;
    const node = NodeDetector.find(context);
    const [statuses, native] = await Promise.all([
      Promise.all(CLI_TOOL_DEFINITIONS.map(tool => probeCli(tool.id, node ?? '', context.extensionPath))),
      includeCodex ? probeCodex(context.extensionPath, node) : undefined,
    ]);
    const catalog = Object.fromEntries(statuses.map(status => [status.id, status]));
    const codex = native && {
      id: 'codex', binaryName: 'codex', name: 'Codex CLI',
      installed: codexInstalled(native), version: native.version, path: native.command?.at(-1),
      error: native.status === 'ready' ? undefined : native.status,
      minimumVersion: native.status === 'old' ? CODEX_MIN : undefined,
    };
    return { ...catalog, codex };
  }
}
