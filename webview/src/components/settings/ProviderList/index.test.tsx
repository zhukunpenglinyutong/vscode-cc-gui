import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import ProviderList from './index';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
beforeEach(() => { window.sendToJava = vi.fn(); });

function request(index: number, name: string) {
  const text = vi.mocked(window.sendToJava!).mock.calls[index][0];
  expect(text.startsWith(name + ':')).toBe(true);
  return JSON.parse(text.slice(name.length + 1));
}

function reply(requestId: string, success: boolean) {
  const content = JSON.stringify({ requestId, success, error: 'Write conflict' });
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { type: 'provider_write_result', content } })); });
}

function startConversion() {
  const addToast = vi.fn();
  const onEdit = vi.fn();
  const providers = [{ id: 'original', name: 'Imported', source: 'cc-switch' }];
  render(<ProviderList providers={providers} onAdd={vi.fn()} onEdit={onEdit} onDelete={vi.fn()} onSwitch={vi.fn()} addToast={addToast} />);
  fireEvent.click(screen.getByTitle('common.edit'));
  fireEvent.click(screen.getByText('settings.provider.convertAndEdit'));
  fireEvent.click(screen.getByText('settings.provider.confirmConvert'));
  return { addToast, onEdit };
}

it('never removes imported data on an unrelated or failed add result', () => {
  const { addToast, onEdit } = startConversion();
  const add = request(0, 'add_provider');
  expect(window.sendToJava).toHaveBeenCalledOnce();
  expect(addToast).not.toHaveBeenCalled();
  reply('unrelated', true);
  reply(add.requestId, false);
  reply(add.requestId, true);
  expect(window.sendToJava).toHaveBeenCalledOnce();
  expect(addToast).toHaveBeenCalledWith('Write conflict', 'error');
  expect(onEdit).not.toHaveBeenCalled();
});

it.each([false, true])('requires a confirmed deletion before opening the local copy (success %s)', success => {
  const { addToast, onEdit } = startConversion();
  const add = request(0, 'add_provider');
  reply(add.requestId, true);
  const remove = request(1, 'delete_provider');
  expect(remove.id).toBe('original');
  expect(remove.requestId).not.toBe(add.requestId);
  expect(addToast).not.toHaveBeenCalled();
  expect(onEdit).not.toHaveBeenCalled();
  reply(remove.requestId, success);
  if (success) {
    expect(onEdit).toHaveBeenCalledWith(expect.objectContaining({ id: add.id }));
    expect(addToast).toHaveBeenCalledWith('settings.provider.convertSuccess', 'success');
  } else {
    expect(addToast).toHaveBeenCalledWith('Write conflict', 'error');
    expect(onEdit).not.toHaveBeenCalled();
  }
});

it('refreshes after a timeout and ignores a late add result', () => {
  vi.useFakeTimers();
  try {
    const { onEdit } = startConversion();
    const add = request(0, 'add_provider');
    act(() => { vi.advanceTimersByTime(15001); });
    reply(add.requestId, true);
    expect(window.sendToJava).toHaveBeenCalledTimes(2);
    expect(window.sendToJava).toHaveBeenLastCalledWith('get_providers:');
    expect(onEdit).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
