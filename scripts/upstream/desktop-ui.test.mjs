import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chatFrames } from './desktop-ui.mjs';

test('desktop discovery ignores detached frames and waits for both live hosts to be ready', async () => {
  const ready = () => ({
    isDetached:() => false,
    locator:() => ({ isVisible:async () => true }),
    evaluate:async () => true,
  });
  const stale = {
    isDetached:() => true,
    locator:() => ({ isVisible:async () => { throw new Error('Frame was detached'); } }),
  };
  const first = ready();
  const second = ready();
  let checks = 0;
  second.evaluate = async () => ++checks > 1;
  const frames = await chatFrames({ frames:() => [stale, first, second] });
  assert.deepEqual(frames, [first, second]);
  assert.equal(checks, 2);
  const broken = { ...stale, isDetached:() => false };
  await assert.rejects(chatFrames({ frames:() => [broken, first, second] }), /Frame was detached/);
});
