import type { Webview } from 'vscode';
import type { BridgeMessage } from '../types';
import { isRecord } from './fileUndoPlan';

const commandName = /^[a-zA-Z][a-zA-Z0-9_]{0,79}$/;
const requestKey = /^[1-9][0-9]{0,14}$/;

/** A JS realm has a shorter lifetime than its Webview. Bind async replies to both. */
export class PageChannel {
  setTitle?: (title: string) => void;
  private epoch = 0;
  private ready = false;
  private lastRequest = 0;
  private readonly waiting: unknown[] = [];
  private revision = 0;
  private closed = false;
  private sdkReady = false;
  private sdkDelivered = false;
  private target: Webview;

  constructor(readonly raw: Webview) {
    this.target = raw;
  }

  get view() { return this.target; }

  resetBinding() {
    if (!this.epoch) return;
    const revision = ++this.revision;
    this.target = new Proxy(this.raw, {
      get: (target, property) => {
        if (property === 'postMessage') return (data: unknown) => {
          if (this.closed || revision !== this.revision || !this.ready || !isRecord(data)) return Promise.resolve(false);
          return target.postMessage({ ...data, epoch: this.epoch });
        };
        return Reflect.get(target, property, target);
      },
    });
    this.raw.postMessage({ type: 'binding_changed', epoch: this.epoch, revision });
  }

  open(epoch: unknown) {
    if (this.closed || typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch <= this.epoch) return false;
    this.epoch = epoch;
    this.ready = false;
    this.sdkDelivered = false;
    this.lastRequest = 0;
    this.resetBinding();
    return true;
  }

  accepts(epoch: unknown) {
    return !this.closed && (this.epoch ? epoch === this.epoch : epoch === undefined);
  }

  runtimeReady() {
    this.sdkReady = true;
    if (this.sdkDelivered || (this.epoch && !this.ready)) return;
    this.sdkDelivered = true;
    this.view.postMessage({ type: 'callback', name: 'onSdkLoaded', args: [] });
  }

  command(data: unknown) {
    if (!this.ready) this.waiting.push(data);
    else this.view.postMessage(data);
  }

  close() {
    this.closed = true;
    this.waiting.length = 0;
    this.lastRequest = 0;
  }

  decode(data: Record<string, unknown>): BridgeMessage | undefined {
    if (!this.accepts(data.epoch) || data.type !== 'bridge' || typeof data.payload !== 'string') return;
    const { requestId, payload } = data;
    if (requestId !== undefined) {
      if (typeof requestId !== 'string' || !requestKey.test(requestId) || Number(requestId) <= this.lastRequest) return;
      this.lastRequest = Number(requestId);
    }
    const split = payload.indexOf(':');
    const event = split < 0 ? payload : payload.slice(0, split);
    const content = split < 0 ? '' : payload.slice(split + 1);
    const webview = this.view;
    let settled = false;
    const reply = (success: boolean, code = success ? 'accepted' : 'rejected') => {
      if (settled) return;
      settled = true;
      if (requestId !== undefined || !success) {
        webview.postMessage({ type: 'bridge_result', requestId, success, code });
      }
    };
    if (!commandName.test(event)) { reply(false, 'invalid'); return; }
    if (data.revision !== undefined && data.revision !== this.revision && (
      requestId !== undefined || event.startsWith('sync_') || event.startsWith('history_')
    )) { reply(false, 'stale_binding'); return; }
    if (event === 'frontend_ready') {
      if (this.ready) { reply(true); return; }
      this.ready = true;
      if (this.sdkReady) this.runtimeReady();
      for (const item of this.waiting.splice(0)) this.view.postMessage(item);
    } else if (this.epoch && !this.ready) {
      reply(false, 'not_ready');
      return;
    }
    return { event, content, webview, reply };
  }
}
