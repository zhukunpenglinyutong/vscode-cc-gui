/**
 * Prints the Codex CLI the bridge would start: its path, then its version line.
 *
 * CliStatusDetector runs this when node is a WSL binary. It resolves the CLI
 * inside WSL with the bridge's own logic, so the settings page reports the same
 * install a chat would use and no shell script has to survive wsl.exe quoting.
 * Exits 1 when no candidate starts.
 */

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { buildCliSpawnEnv, resolveCliSpawn } from '../../utils/cli-path.js';
import { getCodemossDir, isMainEntryModule } from '../../utils/path-utils.js';
import { resolveCodexCli } from './codex-cli-resolver.js';
import { CODEX_PROBE_TIMEOUT_MS, parseCodexVersion } from './codex-cli-version.js';

const VERSION_TIMEOUT_MS = 5_000;

const resolveLikeTheDaemon = () => resolveCodexCli({
  depsRoot: join(getCodemossDir(), 'dependencies', 'codex-sdk', 'node_modules'),
  nodePath: process.execPath,
});

function readCodexVersion([file, ...args], remaining) {
  try {
    // Windows npm shims require the same launch rules as app-server.
    const launch = resolveCliSpawn(file, [...args, '--version'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: Math.min(VERSION_TIMEOUT_MS, remaining),
      env: buildCliSpawnEnv(file),
    });
    return execFileSync(launch.file, launch.args, launch.options);
  } catch {
    // A broken launcher must not prevent trying the remaining candidates.
    return null;
  }
}

function selectCommand(candidates, readVersion, deadline) {
  // An explicit override is the resolver's sole candidate. In automatic
  // discovery an older install must not mask a usable one later on PATH.
  let outdated;
  for (const { command } of candidates) {
    const remaining = Math.ceil(deadline - performance.now());
    if (remaining <= 0) break;
    const output = readVersion(command, remaining);
    for (const line of output?.split(/\r?\n/) ?? []) {
      const versionLine = line.trim();
      const version = parseCodexVersion(versionLine);
      if (!version) continue;
      if (version.status === 'ready') return { command, versionLine };
      outdated ??= { command, versionLine };
      break;
    }
  }
  return outdated;
}

/**
 * @param {object} [deps]
 * @param {() => {candidates?: {command: string[]}[]}} [deps.resolve]
 * @param {(command: string[], remaining: number) => string|null} [deps.readVersion]
 * @param {boolean} [deps.json] Keep the selected argv for the VS Code host.
 */
export function probeCodexCli({ resolve = resolveLikeTheDaemon, readVersion = readCodexVersion, json = false } = {}) {
  // Leave time for Node startup and the reply, even if later candidates hang.
  const deadline = performance.now() + CODEX_PROBE_TIMEOUT_MS - 1_000;
  const { candidates = [] } = resolve();
  const found = selectCommand(candidates, readVersion, deadline);
  if (json) return found ?? (candidates.length ? { failed: true, command: candidates[0].command } : null);
  return found ? { path: found.command.at(-1), versionLine: found.versionLine } : null;
}

if (isMainEntryModule(import.meta.url)) {
  const json = process.argv.includes('--json');
  const found = probeCodexCli({ json });
  if (json) {
    process.stdout.write(JSON.stringify(found));
  } else {
    if (found) {
      process.stdout.write(`${found.path}\n${found.versionLine}\n`);
    }
    process.exitCode = found ? 0 : 1;
  }
}
