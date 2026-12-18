import * as fs from 'fs';
import { isAbsolute } from 'path';
import { inWorkspace } from './ClaudeRuntime';

import { mediaTypeForImagePath, type ImageBlockLoader } from './claudeImageRestore';

function rasterType(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (/^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
}

// A marker is untrusted text. A failed check leaves it visible as text.
export function workspaceImageLoader(workspace: string): ImageBlockLoader {
  return file => {
    if (!isAbsolute(file) || !isAbsolute(workspace)) return null;
    try {
      const real = fs.realpathSync(file);
      if (file !== real || !inWorkspace(fs.realpathSync(workspace), real)) return null;
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 5 * 1024 * 1024) return null;
      const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const current = fs.fstatSync(fd);
        if (current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size) return null;
        const bytes = Buffer.alloc(stat.size);
        if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) return null;
        const media = rasterType(bytes);
        if (!media || media !== mediaTypeForImagePath(file)) return null;
        return { type: 'image', source: { type: 'base64', media_type: media, data: bytes.toString('base64') } };
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return null;
    }
  };
}
