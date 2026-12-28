import './testPage';
import { insertDroppedReferences } from './dropReferences';

it('retires pending path lookups with their draft and keeps other requests alive', () => {
  const bridge = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = bridge;
  const insert = vi.fn();
  window.insertFileReferencesAtCursor = insert;
  function drop(name: string) {
    const data = new DataTransfer();
    data.setData('text/plain', name);
    const controller = new AbortController();
    expect(insertDroppedReferences(data, controller.signal)).toBe(true);
    const line = bridge.mock.calls.at(-1)?.[0];
    if (!line?.startsWith('resolve_drop_paths:')) throw new Error('Missing path request');
    const { requestId } = JSON.parse(line.slice(line.indexOf(':') + 1));
    const reply = JSON.stringify({ requestId, paths: ['/workspace/' + name] });
    return { controller, reply };
  }
  const first = drop('src/first.ts');
  const second = drop('src/second.ts');
  const receive = window.onDropPathsResolved;
  if (!receive) throw new Error('Missing drop callback');
  first.controller.abort();
  expect(window.onDropPathsResolved).toBe(receive);
  receive(first.reply);
  expect(insert).toHaveBeenCalledTimes(0);
  receive(second.reply);
  expect(insert).toHaveBeenCalledExactlyOnceWith(['/workspace/src/second.ts']);
  expect(window.onDropPathsResolved).toBeUndefined();
  const last = drop('src/last.ts');
  last.controller.abort();
  expect(window.onDropPathsResolved).toBeUndefined();
  receive(last.reply);
  expect(insert).toHaveBeenCalledTimes(1);
  delete window.insertFileReferencesAtCursor;
});
