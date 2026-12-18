import { resolve } from 'path';
import { inWorkspace } from './ClaudeRuntime';
import { fileURLToPath } from 'url';
import { workspaceImageLoader } from './ClaudeHistoryImages';
import { isRecord } from './fileUndoPlan';

export function localImagePreview(root: string, path: unknown) {
  if (!root || typeof path !== 'string' || path.length > 8192 || /[\x00-\x1f]/.test(path)) return null;
  let file = path;
  if (/^file:/i.test(file)) {
    try {
      const url = new URL(file);
      if (url.hostname || url.search || url.hash) return null;
      file = fileURLToPath(url);
    } catch {
      return null;
    }
  }
  if (/^[\\/]{2}/.test(file) || !/\.(png|jpe?g|gif|webp)$/i.test(file)) return null;
  const target = resolve(root, file);
  if (!inWorkspace(root, target)) return null;
  const source = workspaceImageLoader(root)(target)?.source;
  if (!isRecord(source) || typeof source.media_type !== 'string' || typeof source.data !== 'string') return null;
  return 'data:' + source.media_type + ';base64,' + source.data;
}
