import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { Providers, sent } from './testPage';
import App from '../webview/src/App';
import { requestLocalImage } from '../webview/src/utils/requestLocalImage';
import { getChatZoom, saveChatZoom } from '../webview/src/utils/chatZoomPreference';
import { getFontSizeLevel, saveFontSizeLevel } from '../webview/src/utils/fontSizePreference';

it('settles a matching VS image once and retires late replies on a binding change', () => {
  const bridge = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = bridge;
  const result = vi.fn();
  const request = () => {
    requestLocalImage('a.png', result);
    const line = bridge.mock.calls.at(-1)?.[0];
    if (!line?.startsWith('preview_local_image:')) throw new Error('missing preview request');
    return JSON.parse(line.slice(line.indexOf(':') + 1)).requestId;
  };
  const respond = (requestId: string) => window.dispatchEvent(new MessageEvent('message', {
    data: { type: 'local_image_preview', requestId, src: 'data:image/png;base64,QQ==' },
  }));
  const first = request();
  respond('other');
  respond(first);
  respond(first);
  expect(result).toHaveBeenCalledExactlyOnceWith('data:image/png;base64,QQ==');
  const second = request();
  window.dispatchEvent(new Event('ccgui-binding'));
  respond(second);
  expect(result).toHaveBeenCalledTimes(1);
});

it('does not persist pending zoom or font choices and ignores old replies after a new selection', async () => {
  let finishOlder: (ok: boolean) => void = () => {};
  const older = new Promise<boolean>(resolve => { finishOlder = resolve; });
  sent.mockReturnValueOnce(older).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  saveChatZoom(1.4);
  expect(getChatZoom()).toBe(1);
  expect(localStorage.getItem('chatZoom')).toBeNull();
  const level = getFontSizeLevel();
  saveChatZoom(1.7);
  saveFontSizeLevel(4);
  await act(async () => { finishOlder(true); });
  expect(getChatZoom()).toBe(1.7);
  expect(localStorage.getItem('chatZoom')).toBe('1.7');
  expect(getFontSizeLevel()).toBe(level);
  expect(localStorage.getItem('fontSizeLevel')).toBeNull();
});

it('uses the scoped Webview paste path and discards a delayed reader when the binding changes', async () => {
  let reader: FileReader | undefined;
  vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) { reader = this; });
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  const editor = view.container.querySelector('.input-editable');
  if (!editor) throw new Error('missing input');
  const paste = () => fireEvent.paste(editor, { clipboardData: {
    items: [{ type: 'image/png', getAsFile: () => new File(['A'],'a.png',{ type: 'image/png' }) }],
  } });
  const finish = () => {
    if (!reader) throw new Error('missing reader');
    Object.defineProperty(reader,'result',{value:'data:image/png;base64,QQ=='});
    reader.dispatchEvent(new Event('load'));
  };
  try {
    paste();
    await act(async () => {
      window.dispatchEvent(new Event('ccgui-binding'));
      finish();
    });
    expect(view.container.querySelector('img[src="data:image/png;base64,QQ=="]')).toBeNull();
    paste();
    await act(async () => finish());
    await waitFor(() => expect(view.container.querySelectorAll('img[src="data:image/png;base64,QQ=="]')).toHaveLength(1));
  } finally {
    vi.restoreAllMocks();
  }
});
