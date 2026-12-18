import { realpathSync, statSync } from 'fs';
import { homedir } from 'os';
import { isAbsolute, join } from 'path';
import * as vscode from 'vscode';
import type { ChatBinding } from './ChatSessions';

// Workspace settings must never redirect a user's credentials or history.
// An invalid explicit directory fails closed, including when it disappears.
export function claudeConfigOverride(): string | undefined {
  const setting: unknown = vscode.workspace.getConfiguration?.('ccGui').inspect?.('claudeConfigDir')?.globalValue;
  if (setting != null && typeof setting !== 'string') throw new Error('Invalid Claude directory setting');
  const value = setting?.trim() || process.env.CLAUDE_CONFIG_DIR?.trim();
  if (!value) return;
  const directory = value.startsWith('~/') ? join(homedir(), value.slice(2)) : value;
  if (!isAbsolute(directory) || !statSync(directory).isDirectory()) throw new Error('Invalid Claude directory');
  return realpathSync(directory);
}

export function claudeConfigDirectory() {
  return claudeConfigOverride() ?? join(homedir(), '.claude');
}

// A restarted daemon must not resume a session under a new account.
const frozen = new WeakMap<ChatBinding, { directory?: string; cli: string }>();

export function captureClaudeConfig(cli: string) {
  try {
    return { directory: claudeConfigOverride(), cli };
  } catch {
    return undefined;
  }
}

export function bindClaudeConfig(binding: ChatBinding, cli: string) {
  const config = captureClaudeConfig(cli);
  if (!config) return false;
  const { directory } = config;
  const existing = frozen.get(binding);
  if (existing) return existing.directory === directory && existing.cli === cli;
  freezeClaudeConfig(binding, config);
  return true;
}

export function freezeClaudeConfig(binding: ChatBinding, config: { directory?: string; cli: string }) {
  frozen.set(binding, config);
}

export function boundClaudeConfig(binding: ChatBinding) {
  return frozen.get(binding);
}
