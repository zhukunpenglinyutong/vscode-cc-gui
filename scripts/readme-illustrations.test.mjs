import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const directory = './docs/images/illustrations/';

test('both READMEs reference matching light and dark illustrations in their own language', () => {
  const assets = readdirSync(new URL(directory, root)).filter(name => name.endsWith('.webp'));
  const referenced = new Set();
  const tours = [];
  for (const [file, lang] of [['README.md', 'en'], ['README.zh-CN.md', 'zh']]) {
    const readme = readFileSync(new URL(file, root), 'utf8');
    const suffix = `-${lang}-light.webp`;
    const tour = [];
    for (const [picture] of readme.matchAll(/<picture>[\s\S]*?<\/picture>/g)) {
      if (!picture.includes(directory)) continue;
      const name = picture.match(/<img [^>]*src="([^"]+)"/)?.[1];
      assert.ok(name?.startsWith(directory) && name.endsWith(suffix), picture);
      assert.match(picture, /alt="[^"]+"/);
      assert.match(picture, /media="\(prefers-color-scheme: dark\)"/);
      const dark = name.replace(/-light\.webp$/, '-dark.webp');
      assert.ok(picture.includes('srcset="' + dark + '"'), picture);
      tour.push(name.slice(directory.length, -suffix.length));
      for (const path of [name, dark]) {
        const bytes = readFileSync(new URL(path, root));
        assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', path);
        assert.ok(bytes.length < 450 * 1024, path);
        referenced.add(path.slice(directory.length));
      }
    }
    assert.ok(tour.length > 0, file);
    tours.push(tour);
  }
  assert.deepEqual(tours[0], tours[1]);
  assert.deepEqual([...referenced].sort(), assets.sort());
});
