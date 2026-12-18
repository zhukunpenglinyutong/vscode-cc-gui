import { UsageExport } from '../services/UsageExport';
import type { ExtensionContext, Webview } from 'vscode';
import { UsageJobs } from '../services/UsageJobs';
import { requestObject } from '../services/chatRequest';

import { BridgeContext, BridgeHandler, BridgeMessage } from '../types';

export class UsageStatisticsHandler implements BridgeHandler {
  readonly supportedEvents = ['get_usage_statistics'] as const;

  constructor(private readonly context: BridgeContext) {}

  handle({ event, content, webview }: BridgeMessage): boolean {
    if (event !== 'get_usage_statistics') {
      return false;
    }
    this.context.callbacks.getUsageStatistics(content, webview);
    return true;
  }
}

export class LocalUsageHandler {
  private readonly exports = new UsageExport();
  private readonly jobs: UsageJobs;
  constructor(context: ExtensionContext) { this.jobs = new UsageJobs(context); }

  handle({event,content,webview}: BridgeMessage) {
    if (event !== 'usage_sync' && event !== 'usage_stop' && event !== 'usage_export') return;
    const data = requestObject(content);
    if (!data || typeof data.id !== 'string' || !/^[\w-]{1,64}$/.test(data.id)) return false;
    if (event === 'usage_export') return this.exports.save(webview,data.id,data);
    if (event === 'usage_stop') return this.jobs.stop(webview,data.id) || this.exports.release(webview,data.id);
    return this.jobs.start(webview,data.id,data.source);
  }

  pause(view: Webview) { this.jobs.pause(view); }
  release(view: Webview) { this.jobs.stop(view); this.exports.release(view); }
}
