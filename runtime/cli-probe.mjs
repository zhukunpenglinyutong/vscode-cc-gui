// Isolate synchronous upstream discovery (including Windows npm shims) from the extension host.
import { spawnSync } from 'node:child_process';
import { constants, accessSync, statSync } from 'node:fs';
import { basename, dirname, delimiter, isAbsolute } from 'node:path';
import * as cli from '../ai-bridge/utils/cli-path.js';
import { resolveZcodeCliPath } from '../ai-bridge/services/zcode/zcode-config.js';
import { verifyAgyBinary } from '../ai-bridge/services/gemini/agy-binary-verifier.js';

const resolvers = {
  grok: cli.resolveGrokCliPath, kimi: cli.resolveKimiCliPath, opencode: cli.resolveOpenCodeCliPath,
  pi: cli.resolvePiCliPath, omp: cli.resolveOmpCliPath, zcode: resolveZcodeCliPath,
  dsh: () => cli.resolveCliPath({ binaryName: 'dsh', homeCandidates: ['{home}/.hermes/node/bin/{bin}', '{home}/.dsh/bin/{bin}'] }),
  minimax: cli.resolveMiniMaxCliPath, gemini: cli.resolveGeminiCliPath,
};

function probe(id, override) {
  if (!Object.hasOwn(resolvers, id)) return { reason: 'unsupported' };
  if (!override && (process.env.CCGUI_OFFLINE || process.env.CCGUI_OFFLINE_PREVIEW)) return { reason: 'not_found' };
  const path = override || resolvers[id]();
  if (!path || !isAbsolute(path) || !statSync(path, { throwIfNoEntry: false })?.isFile()) return { reason: 'not_found' };
  if (id === 'zcode') return /\.cjs$/i.test(path) ? { path, version: 'unknown' } : { reason: 'wrong_entry' };
  if (id === 'gemini' && !/^agy(?:\.exe|\.cmd|\.bat)?$/i.test(basename(path))) return { reason: 'lookalike' };
  accessSync(path, constants.X_OK);
  process.env.PATH = dirname(path) + delimiter + process.env.PATH;
  if (id === 'gemini') {
    const result = verifyAgyBinary(path);
    return result.ok ? { path, version: result.version } : { reason: result.reason };
  }
  for (const flag of ['--version', '-v']) {
    const command = cli.resolveCliSpawn(path, [flag], { encoding: 'utf8', timeout: 4500, windowsHide: true });
    const result = spawnSync(command.file, command.args, command.options);
    if (result.error?.code === 'ETIMEDOUT') return { reason: 'timeout' };
    if (result.status !== 0) continue;
    const version = /\b[vV]?(\d+\.\d+(?:\.\d+)?(?:[-+][A-Za-z0-9.-]+)?)/.exec(result.stdout + '\n' + result.stderr)?.[1];
    if (version) return { path, version };
  }
  return { reason: 'probe_failed' };
}

try {
  console.log(JSON.stringify(probe(process.argv[2], process.argv[3])));
} catch (error) {
  console.log(JSON.stringify({ reason: error?.code === 'EACCES' ? 'permission_denied' : 'probe_failed' }));
}
