import * as vscode from 'vscode';
import type { RuntimeProviderId } from '../types';

export function postMode(webview: vscode.Webview, provider: RuntimeProviderId, content: string): void {
  webview.postMessage({ type: 'mode_received', provider, content });
}

export function postJson(webview: vscode.Webview, type: string, payload: unknown): void {
  webview.postMessage({ type, content: JSON.stringify(payload) });
}

export function postRaw(webview: vscode.Webview, type: string, content: string): void {
  webview.postMessage({ type, content });
}

export function callWindowFunction(webview: vscode.Webview, functionName: string, payload?: unknown): void {
  callWindowArgs(webview, functionName, payload === undefined ? [] : [JSON.stringify(payload)]);
}

export function callWindowArgs(webview: vscode.Webview, name: string, args: unknown[]): void {
  webview.postMessage({ type: 'callback', name, args });
}

export function parseJson<T>(content: string, fallback: T): T {
  try {
    return JSON.parse(content) as T;
  } catch {
    return fallback;
  }
}

export function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? value as T[] : [];
}
