import { execFile } from 'child_process';
import { join } from 'path';
import type { BridgeContext, BridgeHandler, BridgeMessage } from '../types';
import { callWindowFunction } from './helpers';
import { NodeDetector } from '../../nodeDetector';
import { isCliOnlyProvider, validCliModel } from '../../cli/cliTools';
import { probeCli, cliEnvironment } from '../../cli/cliProbe';
import { dshEnvironment, extractJsonObject } from '../services/DshBridgeCommand';
import { isRecord } from '../services/fileUndoPlan';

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

export function cliCatalogRequest(content: string) {
  try {
    const request: unknown = JSON.parse(content);
    if (!isRecord(request)) return;
    const { provider, requestId } = request;
    if (typeof provider === 'string' && isCliOnlyProvider(provider)
      && typeof requestId === 'string' && /^models-[\w-]{1,80}$/.test(requestId)) {
      return { provider, requestId };
    }
  } catch { /* Invalid requests must not launch a probe. */ }
}

export class CliModelsHandler implements BridgeHandler {
  readonly supportedEvents = ['get_cli_models'] as const;
  private readonly pending = new WeakMap<BridgeMessage['webview'], AbortController>();
  constructor(private readonly context: BridgeContext) {}

  release(view: BridgeMessage['webview']) {
    const controller = this.pending.get(view);
    this.pending.delete(view);
    controller?.abort();
  }

  async handle({ event, content, webview }: BridgeMessage): Promise<boolean> {
    const request = cliCatalogRequest(content);
    if (event !== 'get_cli_models' || !request
      || request.provider !== this.context.callbacks.getActiveProvider(webview)) return false;
    const { provider, requestId } = request;
    const controller = new AbortController();
    const previous = this.pending.get(webview);
    this.pending.set(webview, controller);
    previous?.abort();
    const reply = (catalog?: ReturnType<typeof cliCatalog>) => {
      if (this.pending.get(webview) !== controller) return;
      this.pending.delete(webview);
      if (provider !== this.context.callbacks.getActiveProvider(webview)) return;
      callWindowFunction(webview, 'setCliModels', catalog ? { ...catalog, requestId }
        : { success: false, requestId, provider, error: 'CLI catalog unavailable. Check installation and login.', models: [] });
    };
    const context = this.context.extensionContext;
    try {
      const node = NodeDetector.find(context);
      const status = node && await probeCli(provider, node, context.extensionPath, controller.signal);
      if (controller.signal.aborted) return false;
      if (!node || !status || !status.path || provider !== this.context.callbacks.getActiveProvider(webview)) {
        reply();
        return false;
      }
      const cwd = join(context.extensionPath, 'ai-bridge');
      const env = { ...process.env, ...(provider === 'dsh' && dshEnvironment({})), ...cliEnvironment(provider, status.path) };
      if (provider === 'omp') {
        delete env.PI_CODING_AGENT_DIR;
        delete env.PI_CODING_AGENT_SESSION_DIR;
      }
      const child = execFile(node, [join(cwd, 'channel-manager.js'), provider, 'listModels'],
        { cwd, env, signal: controller.signal, timeout: 45000, windowsHide: true, maxBuffer: 4_000_000 }, (error, stdout) => {
          reply(error ? undefined : cliCatalog(provider, stdout));
        });
      child.stdin?.end();
      return true;
    } catch {
      reply();
      return false;
    }
  }
}
