import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, sep, win32 } from 'node:path';

export function installCliArgs(code, platform) {
  const root = dirname(code);
  if (platform !== 'win32') {
    const resources = platform === 'darwin' ? '../Resources' : 'resources';
    return [join(root, resources, 'app/out/cli.js'), '--ms-enable-electron-run-as-node'];
  }
  // Windows keeps older builds next to the active one. Read the bundled
  // launcher's chosen directory without executing any batch commands.
  const launcher = readFileSync(join(root, 'bin/code.cmd'), 'utf8');
  const match = /"%~dp0\.\.\\(?:([a-f0-9]{10})\\)?resources\\app\\out\\cli\.js"( --ms-enable-electron-run-as-node)? %\*/i.exec(launcher);
  if (!match) throw new Error('Unrecognized VS Code Windows CLI layout');
  const cli = realpathSync(join(root, match[1] ?? '', 'resources/app/out/cli.js'));
  if (!cli.startsWith(realpathSync(root) + sep)) throw new Error('VS Code CLI outside installation');
  return match[2] ? [cli, '--ms-enable-electron-run-as-node'] : [cli];
}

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
