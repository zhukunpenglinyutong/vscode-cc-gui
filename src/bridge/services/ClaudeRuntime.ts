import { readFileSync, realpathSync, statSync } from 'fs';
import { homedir } from 'os';
import { isAbsolute, join, relative, sep } from 'path';
import { TextDecoder } from 'util';
import { supportsIndependentUltracode } from '../../../ai-bridge/services/claude/ultracode.js';
import type { ChatBinding } from './ChatSessions';
import { isRecord } from './fileUndoPlan';

const modes = new Set(['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions']);
const efforts = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const images = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

export function inWorkspace(root: string, target: string): boolean {
  const name = relative(root, target);
  return !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
}

/** Check the same physical directory that the child and SDK will use.
 * Missing trust API or an unresolvable path must never grant project settings. */
export function resolveWorkspaceDirectory(root: string, cwd: string, trusted: boolean) {
  if (!root) return { error: 'workspace_missing' };
  if (trusted !== true) return { error: 'workspace_untrusted' };
  if (isAbsolute(root) && isAbsolute(cwd)) {
    try {
      const directory = realpathSync(cwd);
      if (statSync(directory).isDirectory() && inWorkspace(realpathSync(root), directory)) return { directory };
    } catch {
      // A removed directory or broken symlink is not a valid launch target.
    }
  }
  return { error: 'working_directory_unavailable' };
}

export function trustedClaudeDirectory(root: string, cwd: string, trusted: boolean) {
  return resolveWorkspaceDirectory(root, cwd, trusted).directory;
}

/** Only a preflight. The actual CLI version and applied workflow setting
 * are checked again by the pinned SDK adapter before it enqueues any prompt. */
export function canRequestUltracode(cliOverride = '') {
  if (/^(1|true)$/i.test(process.env.CLAUDE_CODE_DISABLE_WORKFLOWS ?? '')) return false;
  if (cliOverride.trim() || process.env.CLAUDE_CODE_PATH?.trim()) return true;
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(homedir(), '.codemoss', 'dependencies',
      'claude-sdk', 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'manifest.json'), 'utf8'));
    return isRecord(manifest) && supportsIndependentUltracode(manifest.version);
  } catch {
    return false;
  }
}

interface ClaudeAttachment {
  fileName: string;
  mediaType: string;
  data: string;
  vscodeContent?: 'pdf' | 'utf8';
}

/** Never drop the body of an attachment or turn it into a filename-only prompt. */
export function claudeAttachments(value: unknown): ClaudeAttachment[] | undefined {
  if (!Array.isArray(value) || !value.length) return;
  const result: ClaudeAttachment[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return;
    const { fileName, mediaType, data } = entry;
    if (typeof fileName !== 'string' || !fileName.trim() || /[\r\n\0]/.test(fileName)
      || typeof mediaType !== 'string' || typeof data !== 'string' || !data) return;
    const bytes = Buffer.from(data, 'base64');
    if (bytes.toString('base64') !== data) return;
    if (images.has(mediaType)) {
      result.push({ fileName, mediaType, data });
    } else if (mediaType === 'application/pdf') {
      if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) return;
      result.push({ fileName, mediaType, data, vscodeContent: 'pdf' });
    } else {
      if (mediaType.startsWith('image/') || bytes.includes(0)) return;
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        return;
      }
      result.push({ fileName, mediaType, data, vscodeContent: 'utf8' });
    }
  }
  return result;
}

export function prepareClaudeRuntime(
  binding: ChatBinding, params: Record<string, unknown>, trusted: boolean, streaming: boolean, cliOverride = '',
): boolean {
  const cwd = trustedClaudeDirectory(binding.workspace, binding.cwd, trusted);
  if (!cwd || binding.provider !== 'claude') return false;
  const rawMode = params.permissionMode ?? binding.mode;
  const permissionMode = rawMode === 'autoEdit' ? 'acceptEdits' : rawMode;
  if (typeof permissionMode !== 'string' || !modes.has(permissionMode)) return false;
  if (permissionMode === 'bypassPermissions' && binding.mode !== permissionMode) return false;
  const ultracode = params.ultracode ?? binding.claudeUltracode ?? false;
  if (typeof ultracode !== 'boolean' || (ultracode && !canRequestUltracode(cliOverride))) return false;
  const attachments = claudeAttachments(params.attachments);
  if (params.attachments !== undefined && !attachments) return false;
  const effort = params.reasoningEffort ?? binding.effort;
  if (typeof effort === 'string' && efforts.has(effort)) params.reasoningEffort = effort;
  else delete params.reasoningEffort;
  if (binding.claudeThinking !== undefined) {
    params.disableThinking = !binding.claudeThinking;
    if (!binding.claudeThinking) delete params.reasoningEffort;
  }
  if (attachments) params.attachments = attachments;
  Object.assign(params, {
    cwd, workspacePath: cwd, projectTrusted: true, permissionMode, ultracode,
    streaming: params.streaming ?? streaming, model: params.model || binding.model,
  });
  return true;
}
