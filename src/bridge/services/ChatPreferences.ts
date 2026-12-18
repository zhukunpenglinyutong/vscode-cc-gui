import type { Memento } from 'vscode';
import { notificationFields, notificationKey, type NotificationKey } from '../chatPreferences';
import type { BridgeMessage } from '../types';
import { requestObject } from './chatRequest';
import { isRecord } from './fileUndoPlan';
import { evidenceOwner } from './PageChannel';

const validId = (id: unknown) => typeof id === 'string' && /^[\w-]{1,120}$/.test(id);
const validZoom = (value: unknown): value is number => typeof value === 'number' && value >= 0.5 && value <= 2;
const validLevel = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 6;

export function chatDisplay(state: Memento) {
  const chatZoom = state.get<unknown>('ccg.chat_zoom');
  const fontSizeLevel = state.get<unknown>('ccg.font_size_level');
  return {
    chatZoom: validZoom(chatZoom) ? chatZoom : undefined,
    fontSizeLevel: validLevel(fontSizeLevel) ? fontSizeLevel : undefined,
  };
}

function isSoundConfig(key: NotificationKey) {
  return key === 'sound_only_when_unfocused' || key === 'sound_notification_enabled';
}

export function notificationEnabled(state: Memento, key: NotificationKey) {
  if (!isSoundConfig(key)) return state.get<unknown>('ccg.' + key) === true;
  const config = state.get<unknown>('ccg.soundConfig');
  return isRecord(config) && config[notificationFields[key]] === true;
}

function preference(message: BridgeMessage, state: Memento) {
  const { event, content, webview } = message;
  const data = requestObject(content);
  if (!data || !evidenceOwner(webview)) return;
  if (event === 'set_chat_zoom') {
    if (validZoom(data.chatZoom) && validId(data.chatZoomRequestId)) {
      return state.update('ccg.chat_zoom', data.chatZoom);
    }
    return;
  }
  if (event === 'set_font_size_level') {
    if (validLevel(data.fontSizeLevel) && validId(data.fontSizeRequestId)) {
      return state.update('ccg.font_size_level', data.fontSizeLevel);
    }
    return;
  }
  const key = event.slice(4);
  if (!notificationKey(key)) return;
  if (event.startsWith('get_')) {
    if (validId(data.requestId)) {
      return webview.postMessage({type:'chat_preference', requestId:data.requestId, key,
        enabled:notificationEnabled(state, key)});
    }
    return;
  }
  const field = notificationFields[key];
  const value = data[field];
  if (typeof value !== 'boolean') return;
  if (!isSoundConfig(key)) return state.update('ccg.' + key, value);
  const config = state.get<unknown>('ccg.soundConfig', {});
  if (isRecord(config)) return state.update('ccg.soundConfig', { ...config, [field]:value });
}

// One dispatcher owns the VS Memento shared by all pages. Serializing also
// keeps a rapid wheel burst from completing writes in reverse order.
export class ChatPreferences {
  private pending = Promise.resolve();

  handle(message: BridgeMessage, state: Memento) {
    const result = this.pending.then(async () => {
      const operation = preference(message, state);
      return operation !== undefined && await operation !== false;
    });
    this.pending = result.then(() => {}, () => {}); // The dispatcher reports the failed operation to its caller.
    return result;
  }
}
