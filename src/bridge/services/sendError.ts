// CLI errors may include request settings, raw HTTP headers or a complete config.
// Forward the diagnostic alone. Never display unstructured stderr verbatim.
export function sendErrorText(payload: string, fromStderr: boolean): string {
  const fallback = 'Request failed. Check the CLI login and provider configuration.';
  let text: string;
  try {
    const result: unknown = JSON.parse(payload);
    if (typeof result === 'string') text = result;
    else if (result && typeof result === 'object' && 'error' in result && typeof result.error === 'string') {
      text = result.error;
    } else if (result && typeof result === 'object' && 'message' in result && typeof result.message === 'string') {
      text = result.message;
    } else return fallback;
  } catch {
    if (fromStderr || /^\s*(?:\{|\[)/.test(payload)) return fallback;
    text = payload;
  }
  const credentials = /(?:api[_ -]?key|authorization|token\b|password|secret|cookie|bearer\s|\bsk-|:\/\/[^/\s]+@)/i;
  return !text.trim() || credentials.test(text) || /[{}]/.test(text) ? fallback : text;
}
