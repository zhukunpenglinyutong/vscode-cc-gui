import { execFile } from 'child_process';
import { join } from 'path';
import type { BridgeContext, BridgeHandler, BridgeMessage } from '../types';
import { callWindowFunction } from './helpers';
import { NodeDetector } from '../../nodeDetector';
import { isCliOnlyProvider } from '../../cli/cliTools';
import { probeCli, cliEnvironment } from '../../cli/cliProbe';
import { dshEnvironment, extractJsonObject } from '../services/DshBridgeCommand';
import { isRecord } from '../services/fileUndoPlan';

export function validCliModel(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s\x00-\x1f]{1,256}$/.test(value)
    && !value.startsWith('-') && !/\[1m\]$/i.test(value);
}

function entries(raw: unknown) {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row: unknown) => {
    if (!isRecord(row) || !validCliModel(row.id)) return [];
    const label = typeof row.label === 'string' ? row.label.slice(0, 256) : row.id;
    const description = typeof row.description === 'string' ? row.description.slice(0, 512) : undefined;
    const supportedReasoningEfforts = Array.isArray(row.supportedReasoningEfforts)
      ? row.supportedReasoningEfforts.filter(validCliModel) : undefined;
    return [{ id: row.id, label, description, supportedReasoningEfforts }];
  });
}

export function cliCatalog(provider: string, stdout: string) {
  const data = extractJsonObject(stdout);
  if (!data || data.success !== true || (data.provider !== undefined && data.provider !== provider)
    || !Array.isArray(data.models)) return;
  const models = entries(data.models);
  if (data.models.length && !models.length) return;
  return { provider, success: true, models, roles: entries(data.roles),
    defaultModel: validCliModel(data.defaultModel) ? data.defaultModel : undefined };
}

export class CliModelsHandler implements BridgeHandler {
  readonly supportedEvents = ['get_cli_models'] as const;
  constructor(private readonly context: BridgeContext) {}

  async handle({ event, content: provider, webview }: BridgeMessage): Promise<boolean> {
    if (event !== 'get_cli_models' || !isCliOnlyProvider(provider)
      || provider !== this.context.callbacks.getActiveProvider(webview)) return false;
    const context = this.context.extensionContext;
    const node = NodeDetector.find(context);
    const fail = () => callWindowFunction(webview, 'setCliModels',
      { success: false, provider, error: 'CLI catalog unavailable. Check installation and login.', models: [] });
    try {
      const status = node && await probeCli(provider, node, context.extensionPath);
      if (!node || !status || !status.path) { fail(); return false; }
      if (provider !== this.context.callbacks.getActiveProvider(webview)) return false;
      const cwd = join(context.extensionPath, 'ai-bridge');
      const env = { ...process.env, ...(provider === 'dsh' && dshEnvironment({})), ...cliEnvironment(provider, status.path) };
      if (provider === 'omp') {
        delete env.PI_CODING_AGENT_DIR;
        delete env.PI_CODING_AGENT_SESSION_DIR;
      }
      const child = execFile(node, [join(cwd, 'channel-manager.js'), provider, 'listModels'],
        { cwd, env, timeout: 45000, windowsHide: true, maxBuffer: 4_000_000 }, (error, stdout) => {
          const catalog = !error && cliCatalog(provider, stdout);
          if (catalog) callWindowFunction(webview, 'setCliModels', catalog);
          else fail();
        });
      child.stdin?.end();
      return true;
    } catch {
      fail();
      return false;
    }
  }
}
