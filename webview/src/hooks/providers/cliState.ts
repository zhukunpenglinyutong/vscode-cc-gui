import { useEffect } from 'react';
import { isRecord } from '../../../../vscode-webview/pageState';
import { isValidDshPreset, type PermissionMode } from '../../components/ChatInputBox/types';

declare global {
  interface Window {
    __ccguiCliModes?: Record<string, string[]>;
  }
}

type Slot = [(model: string) => void, (mode: PermissionMode) => void];

export function useCliSnapshot(slots: Record<string, Slot>, preset: (value: string) => void) {
  useEffect(() => {
    if (!window.__ccguiPageState) return;
    const receive = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const state: unknown = event.detail;
      if (!isRecord(state) || typeof state.provider !== 'string') return;
      const { provider, model, permissionMode, dshPreset } = state;
      const modes = window.__ccguiCliModes?.[provider];
      if (!modes || !Object.hasOwn(slots, provider)) return;
      const [setModel, setMode] = slots[provider];
      if (typeof model === 'string' && model) setModel(model);
      if (typeof permissionMode === 'string' && modes.includes(permissionMode)) setMode(permissionMode);
      if (provider === 'dsh' && isValidDshPreset(dshPreset)) preset(dshPreset);
    };
    window.addEventListener('ccgui-cli-state', receive);
    return () => window.removeEventListener('ccgui-cli-state', receive);
  }, [slots, preset]);
}

const latestOption = new Map<string, symbol>();

export async function changeCliOption(event: string, value: string, apply: () => void, failed: () => void) {
  const token = Symbol();
  latestOption.set(event, token);
  const generation = window.__ccguiBinding;
  const accepted = await window.__ccguiRequest?.(event + ':' + value).catch(() => false);
  if (latestOption.get(event) !== token) return;
  latestOption.delete(event);
  if (generation === window.__ccguiBinding) {
    if (accepted) apply();
    else failed();
  }
}
