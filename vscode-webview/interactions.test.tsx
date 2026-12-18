import { NotificationChoices } from './NotificationChoices';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { Providers, sent } from './testPage';
import App from '../webview/src/App';
import { requestLocalImage } from '../webview/src/utils/requestLocalImage';
import { getChatZoom, saveChatZoom } from '../webview/src/utils/chatZoomPreference';
import { getFontSizeLevel, saveFontSizeLevel } from '../webview/src/utils/fontSizePreference';
import { installChatZoomGestures } from '../webview/src/utils/chatZoomGesture';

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

it('prevents browser wheel zoom, keeps input font independent and resets only message zoom', async () => {
  const uninstall = installChatZoomGestures();
  const css = document.documentElement.style;
  try {
    await act(async () => { saveChatZoom(1); saveFontSizeLevel(4); });
    const wheel = new WheelEvent('wheel', {ctrlKey:true, cancelable:true, deltaY:-100});
    // happy-dom implements WheelEvent directly over UIEvent, without modifier keys.
    Object.defineProperty(wheel, 'ctrlKey', {value:true});
    await act(async () => { window.dispatchEvent(wheel); });
    expect(wheel.defaultPrevented).toBe(true);
    expect(css.getPropertyValue('--chat-zoom')).toBe('1.1');
    expect(css.getPropertyValue('--font-scale')).toBe('1.1');
    const reset = new KeyboardEvent('keydown', {ctrlKey:true, cancelable:true, code:'Digit0'});
    await act(async () => { window.dispatchEvent(reset); });
    expect(reset.defaultPrevented).toBe(true);
    expect(css.getPropertyValue('--chat-zoom')).toBe('1');
    expect(css.getPropertyValue('--font-scale')).toBe('1.1');
  } finally {
    uninstall();
  }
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

it('opens only the display and notification controls, commits acknowledged choices and ignores stale reads', async () => {
  sent.mockClear();
  const settings = render(<NotificationChoices />);
  const dialog = settings.container;
  const ask = settings.getByRole('checkbox', { name:'Question alert sound' });
  if (!(ask instanceof HTMLInputElement)) throw new Error('missing question sound preference');
  expect(ask.disabled).toBe(true);
  const zoom = settings.getByRole('combobox', { name:'Message zoom' });
  expect(zoom.textContent).toBe('100%');
  fireEvent.click(zoom);
  sent.mockResolvedValueOnce(false);
  await act(async () => { fireEvent.click(settings.getByRole('option', { name:'125%' })); });
  expect(zoom.textContent).toBe('100%');
  expect(settings.getAllByRole('checkbox')).toHaveLength(4);
  expect(settings.queryByRole('checkbox', {name:/Play alert sounds only when VS Code/i})).toBeNull();
  const queries = sent.mock.calls.map(([line]) => line).filter(line => line.startsWith('get_'));
  expect(queries).toHaveLength(6);
  const receive = (requestId: string, key: string, enabled: boolean) =>
    window.dispatchEvent(new MessageEvent('message', { data: {type:'chat_preference',requestId,key,enabled} }));
  await act(async () => {
    for (const query of queries.reverse()) {
      const split = query.indexOf(':');
      const key = query.slice(4, split);
      receive('stale', key, true);
      receive(JSON.parse(query.slice(split+1)).requestId, key, false);
    }
  });
  expect(ask.checked).toBe(false);
  expect(ask.disabled).toBe(false);
  sent.mockResolvedValueOnce(false);
  await act(async () => { fireEvent.click(ask); });
  expect(ask.checked).toBe(false);
  await act(async () => { fireEvent.click(ask); });
  expect(ask.checked).toBe(true);
  expect(settings.queryByRole('checkbox', {name:/Play alert sounds only when VS Code/i})).toBeTruthy();
  expect(settings.queryByRole('checkbox', {name:/Show system notifications only when VS Code/i})).toBeNull();
  expect(sent).toHaveBeenLastCalledWith('set_ask_user_question_sound_notification_enabled:{"askUserQuestionSoundNotificationEnabled":true}');
  await act(async () => { fireEvent.click(settings.getByRole('button', { name:'Test' })); });
  expect(sent).toHaveBeenLastCalledWith('test_sound:');
  await act(async () => { window.dispatchEvent(new Event('ccgui-binding')); });
  settings.unmount();
  expect(dialog.querySelector('input')).toBeNull();
});

it('keeps the same draft when the first native ID arrives and retires pending file picks on rebind', async () => {
  let reader: FileReader | undefined;
  vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) { reader = this; });
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  const editor = view.container.querySelector('.input-editable');
  const picker = view.container.querySelector('input[type=file]');
  if (!editor || !picker) throw new Error('missing input');
  const file = new File(['A'], 'a.png', {type:'image/png'});
  const finish = () => {
    if (!reader) throw new Error('missing reader');
    Object.defineProperty(reader,'result',{value:'data:image/png;base64,QQ=='});
    reader.dispatchEvent(new Event('load'));
  };
  const count = () => view.container.querySelectorAll('img[src="data:image/png;base64,QQ=="]').length;
  try {
    fireEvent.paste(editor,{clipboardData:{files:[file],items:[]}});
    await act(async () => { window.setSessionId?.('native'); });
    await act(async () => finish());
    expect(count()).toBe(1);
    fireEvent.change(picker,{target:{files:[file]}});
    await act(async () => {
      window.__ccguiBinding = 2;
      window.dispatchEvent(new Event('ccgui-binding'));
    });
    await act(async () => finish());
    expect(count()).toBe(0);
  } finally {
    vi.restoreAllMocks();
  }
});
