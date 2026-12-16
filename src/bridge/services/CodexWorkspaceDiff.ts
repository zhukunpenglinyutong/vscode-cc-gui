import { execFile } from 'child_process';
import { realpathSync } from 'fs';
import { inWorkspace } from './ClaudeRuntime';

interface GitRead {
  text: string;
  truncated: boolean;
}

function read(cwd: string, args: string[]): Promise<GitRead> {
  return new Promise((resolve, reject) => {
    // Do not inherit repository overrides, text converters or user diff tools.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    execFile('git', ['--no-pager', '-c', 'core.fsmonitor=false', ...args],
      { cwd, env, timeout: 10000, maxBuffer: 512 * 1024, encoding: 'utf8', windowsHide: true },
      (error, text) => {
        if (error && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return reject(error);
        resolve({ text, truncated: !!error });
      });
  });
}

export async function workspaceDiff(workspace: string, cwd: string) {
  try {
    const probe = await read(cwd, ['rev-parse', '--show-toplevel']);
    const root = realpathSync(probe.text.replace(/\r?\n$/, ''));
    if (probe.truncated || !inWorkspace(realpathSync(workspace), root) || !inWorkspace(root, realpathSync(cwd))) {
      return { cwd, repository: false, error: 'Open the repository root in a trusted workspace.' };
    }
    const diff = ['diff', '--no-ext-diff', '--no-textconv', '--binary'];
    const [staged, unstaged, files] = await Promise.all([
      read(root, [...diff, '--cached']), read(root, diff),
      read(root, ['ls-files', '--others', '--exclude-standard', '-z']),
    ]);
    return {
      cwd, repository: true, root, readTime: Date.now(), staged: staged.text, unstaged: unstaged.text,
      untracked: files.text.split('\0').slice(0, -1), truncated: staged.truncated || unstaged.truncated || files.truncated,
    };
  } catch {
    return { cwd, repository: false, error: 'Cannot read the Git workspace. Check Git and the working directory.' };
  }
}
