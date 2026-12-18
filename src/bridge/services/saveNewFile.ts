import { randomUUID } from 'crypto';
import * as fs from 'fs';
import { dirname, join } from 'path';

// Native save dialogs identify a destination but don't reserve it. Link a
// fully staged, private file exclusively, never replacing a later writer.
export function saveNewFile(path: string, bytes: Buffer | string, verify?: () => void) {
  const temp = join(dirname(path), '.ccgui-' + randomUUID() + '.tmp');
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    verify?.();
    fs.linkSync(temp, path);
  } finally {
    fs.unlinkSync(temp);
  }
}
