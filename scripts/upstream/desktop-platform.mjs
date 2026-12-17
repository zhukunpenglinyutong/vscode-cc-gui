import { win32 } from 'node:path';

export function desktopOptions(platform, env) {
  if (platform === 'win32') {
    if (!env.SystemRoot) throw new Error('Windows desktop tests require SystemRoot');
    return { reader:[win32.join(env.SystemRoot, 'System32', 'tar.exe'), '-xOf'], launchArgs:[] };
  }
  // The downloaded Electron build cannot use the hosted Ubuntu runner's sandbox.
  const hostedLinux = platform === 'linux' && env.GITHUB_ACTIONS === 'true'
    && env.RUNNER_ENVIRONMENT === 'github-hosted';
  return { reader:['unzip','-p'], launchArgs:hostedLinux ? ['--no-sandbox'] : [] };
}

export function checkDesktopExit(child, stage) {
  if (child.error) {
    const code = child.error.code;
    throw new Error(`VS Code ${stage} failed with ${/^[A-Z0-9_]+$/.test(code) ? code : 'spawn error'}`);
  }
  if (child.status === 0) return;
  // Do not print the extension host's stdout or stderr.
  const frame = (child.stdout + child.stderr).match(/probe\.cjs:\d+:\d+/)?.[0];
  const reason = child.signal ? 'signal ' + child.signal : 'exit ' + child.status;
  throw new Error(`VS Code ${stage} failed with ${reason}` + (frame ? ' at ' + frame : ''));
}
