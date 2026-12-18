import * as fs from 'fs';
import { extname } from 'path';

// A saved filename can be replaced between sessions. Verify the opened file on
// every load, and avoid reading font bytes for ordinary settings snapshots.
export function basicFont(file: string, includeData: boolean) {
  const ext = extname(file).toLowerCase();
  if (ext !== '.otf' && ext !== '.ttf') throw new Error('unsupported_font');
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.size < 12 || before.size > 12 * 1024 * 1024) throw new Error('invalid_font');
  const fd = fs.openSync(file, 'r');
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== before.ino || opened.dev !== before.dev || opened.size !== before.size) throw new Error('font_changed');
    const bytes = Buffer.alloc(includeData ? opened.size : 12);
    if (fs.readSync(fd, bytes) !== bytes.length) throw new Error('invalid_font');
    const format: 'truetype' | 'opentype' | undefined = bytes.readUInt32BE() === 65536 ? 'truetype'
      : bytes.toString('ascii', 0, 4) === 'OTTO' ? 'opentype' : undefined;
    const tables = bytes.readUInt16BE(4);
    if (!format || !tables || tables * 16 + 12 > opened.size) throw new Error('invalid_font');
    return { base64: includeData ? bytes.toString('base64') : undefined, format };
  } finally {
    fs.closeSync(fd);
  }
}
