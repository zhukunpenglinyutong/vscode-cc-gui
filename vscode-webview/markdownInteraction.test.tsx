// @vitest-environment jsdom
// Match MarkdownBlock.test: happy-dom drops the first DOMPurify element (pre).
import { act, fireEvent, render } from '@testing-library/react';
import { sent } from './testPage';
import MarkdownBlock from '../webview/src/components/MarkdownBlock';

it('keeps fenced and inline code LTR as a local image resolves in an RTL reply and routes the link to VS', async () => {
  const bridge = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = bridge;
  const content = [
    '`npm` اجرا کنید [سند](https://example.invalid/docs)',
    '```ts\nconst n = 1;\n```',
    '![تصویر](./plot.png)',
  ].join('\n\n');
  const { container, getByText } = render(<MarkdownBlock content={content} />);
  const line = bridge.mock.calls.find(([name]) => name.startsWith('preview_local_image:'))?.[0];
  if (!line) throw new Error('Missing local preview request');
  const { requestId, path } = JSON.parse(line.slice(line.indexOf(':') + 1));
  expect(path).toBe('./plot.png');
  const src = 'data:image/png;base64,QQ==';
  expect(container.querySelector('img[src]')).toBeNull();
  act(() => { window.dispatchEvent(new MessageEvent('message', {
    data: { type: 'local_image_preview', requestId, src },
  })); });
  expect(container.querySelector('img')?.getAttribute('src')).toBe(src);
  expect(container.querySelector('pre')?.getAttribute('dir')).toBe('ltr');
  expect(container.querySelectorAll('code[dir="ltr"]')).toHaveLength(2);
  expect(container.querySelectorAll('.md-block[dir="auto"]')).toHaveLength(3);
  await act(async () => { fireEvent.click(getByText('سند')); });
  expect(sent).toHaveBeenCalledExactlyOnceWith('open_browser:https://example.invalid/docs');
});
