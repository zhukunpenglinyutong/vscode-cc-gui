import { execFile } from 'child_process';
import { isAbsolute } from 'path';
import * as vscode from 'vscode';
import { notificationEnabled } from './ChatPreferences';
import { requestObject } from './chatRequest';
import { isRecord } from './fileUndoPlan';
import type { ChatBinding } from './ChatSessions';

interface Surface {
  current(): vscode.Webview | undefined;
  label(): string;
  show(): void;
}

const surfaces = new WeakMap<vscode.Webview, Surface & { state: vscode.Memento }>();

export function registerChatSurface(raw: vscode.Webview, state: vscode.Memento, surface: Surface) {
  const entry = { ...surface, state };
  surfaces.set(raw, entry);
  return { dispose() { if (surfaces.get(raw) === entry) surfaces.delete(raw); } };
}

export function chatSurface(raw: vscode.Webview) {
  return surfaces.get(raw)?.label();
}

export function revealChat(raw: vscode.Webview, expected: vscode.Webview) {
  const target = surfaces.get(raw);
  if (!target || target.current() !== expected) return false;
  target.show();
  return true;
}

export async function offerChatRecovery(
  closed: Pick<ChatBinding, 'sessionId' | 'provider'>, language: string, reopen: () => boolean,
) {
  if (closed.provider !== 'codex') return;
  const zh = language.startsWith('zh');
  const notice = zh ? '标签页已关闭，Codex 任务可能已中断。请先检查进度，再决定是否继续。'
    : 'Closing the tab may have interrupted Codex. Check progress before continuing.';
  if (!closed.sessionId) {
    void vscode.window.showWarningMessage(notice);
    return;
  }
  const action = zh ? '重新打开会话' : 'Reopen chat';
  const choice = await vscode.window.showWarningMessage(notice, action);
  if (choice === action && !reopen()) {
    void vscode.window.showWarningMessage(zh ? '无法恢复此会话。请在原工作区的历史记录中重新打开。'
      : 'Could not restore this chat. Reopen it from history in the original workspace.');
  }
}

type Notice = 'question' | 'approval' | 'complete';
const descriptions = {
  question: 'CC GUI · Waiting for your answer',
  approval: 'CC GUI · Waiting for your approval',
  complete: 'CC GUI · Task completed',
};

export function notifyChat(raw: vscode.Webview, kind: Notice) {
  const target = surfaces.get(raw);
  const page = target?.current();
  if (!target || !page) return;
  const { state } = target;
  const complete = kind === 'complete';
  const enabled = notificationEnabled(state, complete
    ? 'task_completion_notification_enabled' : 'ask_user_question_notification_enabled');
  const sound = notificationEnabled(state, complete
    ? 'sound_notification_enabled' : 'ask_user_question_sound_notification_enabled');
  if (!enabled && !sound) return;
  const focused = vscode.window.state?.focused !== false;
  if (enabled && (!focused || !notificationEnabled(state, 'system_notification_only_when_unfocused'))) {
    // Keep source text, titles and file names out of native notifications.
    const action = 'Open chat';
    void vscode.window.showInformationMessage(descriptions[kind], action).then(choice => {
      if (choice === action) revealChat(raw, page);
    });
  }
  if (sound && (!focused || !notificationEnabled(state, 'sound_only_when_unfocused'))) {
    playChatSound(configuredSound(state));
  }
}

export function configuredSound(state: vscode.Memento) {
  const config = state.get<unknown>('ccg.soundConfig');
  const options = isRecord(config) ? config : {};
  return JSON.stringify({soundId:options.selectedSound, path:options.customSoundPath});
}

const macSounds = new Map([['default','Ping'], ['chime','Glass'], ['bell','Tink'], ['ding','Pop'], ['success','Hero']]);

export function playChatSound(content: string) {
  const data = requestObject(content);
  const sound = typeof data?.soundId === 'string' ? data.soundId : 'default';
  const custom = sound === 'custom' && typeof data?.path === 'string' ? data.path : '';
  const options = { windowsHide: true, timeout: 10000 };
  const done = (error: Error | null) => {
    if (error) void vscode.window.showWarningMessage('CC GUI · Cannot play the selected sound. Check your audio settings.');
  };
  if (sound === 'custom' && (!isAbsolute(custom) || custom.includes('\0'))) return done(new Error('invalid_sound'));
  if (process.platform === 'darwin') {
    const builtin = '/System/Library/Sounds/' + (macSounds.get(sound) ?? 'Ping') + '.aiff';
    execFile('/usr/bin/afplay', [custom || builtin], options, done);
  } else if (process.platform === 'linux') {
    execFile('paplay', [custom || '/usr/share/sounds/freedesktop/stereo/complete.oga'], options, done);
  } else if (process.platform === 'win32') {
    // SystemSounds.Play is asynchronous and the short-lived shell can exit before audio starts.
    const command = [
      "$ErrorActionPreference = 'Stop'",
      '$file = $env:CCGUI_SOUND_FILE',
      'if (!$file) { $file = Join-Path $env:SystemRoot "Media\\Windows Notify System Generic.wav" }',
      'if (!$env:CCGUI_SOUND_FILE -and !(Test-Path -LiteralPath $file)) { $file = Join-Path $env:SystemRoot "Media\\Windows Notify.wav" }',
      '(New-Object System.Media.SoundPlayer $file).PlaySync()',
    ].join('; ');
    execFile('powershell.exe', ['-NoProfile','-NonInteractive','-Command',command],
      { ...options, env: { ...process.env, CCGUI_SOUND_FILE: custom } }, done);
  }
}
