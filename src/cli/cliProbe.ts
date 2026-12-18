import { execFile } from 'child_process';
import { dirname, delimiter, isAbsolute, join } from 'path';
import { getCliToolDefinition, type CliToolId, type CliToolStatus } from './cliTools';
import { isRecord } from '../bridge/services/fileUndoPlan';
import { getDshSettings } from '../bridge/services/DshSettingsStore';

export function cliEnvironment(id: CliToolId, path: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { __AI_BRIDGE_ENV_PROBED: '1', CCGUI_VSCODE_CLI: '1' };
  for (const key of getCliToolDefinition(id)?.envKeys ?? []) env[key] = path;
  return env;
}

export async function probeCli(id: CliToolId, node: string, extensionPath: string, signal?: AbortSignal): Promise<CliToolStatus> {
  const tool = getCliToolDefinition(id);
  if (!tool) throw new Error('Unknown CLI');
  const base = { id, name: tool.displayName, binaryName: tool.binaryName };
  const failed = (error: string) => ({ ...base, installed: false, error });
  if (!node || !extensionPath) return failed('node_unavailable');
  const override = (id === 'dsh' && getDshSettings().bin)
    || tool.envKeys.map(key => process.env[key]?.trim()).find(Boolean) || '';
  if (override && !isAbsolute(override)) return failed('invalid_path');
  return new Promise(resolve => {
    execFile(node, [join(extensionPath, 'runtime/cli-probe.mjs'), id, override], {
      signal, cwd: extensionPath, timeout: 12000, windowsHide: true, maxBuffer: 65536,
      env: { ...process.env, __AI_BRIDGE_ENV_PROBED: '1', PATH: dirname(node) + delimiter + process.env.PATH },
    }, (error, stdout) => {
      if (error) return resolve(failed(error.killed ? 'timeout' : 'probe_failed'));
      try {
        const result: unknown = JSON.parse(stdout);
        if (isRecord(result)) {
          const { path, version, reason } = result;
          if (typeof path === 'string' && isAbsolute(path) && typeof version === 'string') {
            return resolve({ ...base, installed: true, path, version });
          }
          if (typeof reason === 'string' && /^[a-z_]{1,40}$/.test(reason)) return resolve(failed(reason));
        }
      } catch { /* A malformed probe cannot authorize a launch. */ }
      resolve(failed('probe_failed'));
    });
  });
}
