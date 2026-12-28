// VS Code injects the CLI modes supported by this host.
declare global {
  interface Window {
    __ccguiCliModes?: Record<string, string[]>;
  }
}

const latestOption = new Map<string, symbol>();

export async function changeCliOption(event: string, value: string, apply: () => void, failed: () => void) {
  const token = Symbol();
  latestOption.set(event, token);
  const generation = window.__ccguiBinding;
  const accepted = await window.__ccguiRequest?.(event + ':' + value).catch(() => false);
  if (latestOption.get(event) !== token) return false;
  latestOption.delete(event);
  if (generation !== window.__ccguiBinding) return false;
  if (accepted) apply();
  else failed();
  return accepted === true;
}
