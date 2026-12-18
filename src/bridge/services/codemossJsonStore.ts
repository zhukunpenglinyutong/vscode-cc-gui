import { ConfigError } from './configTransaction.ts';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/** Builds a path under `~/.codemoss/`, matching the shared config directory jetbrains-cc-gui also reads/writes. */
export function codemossConfigPath(...segments: string[]): string {
  return path.join(os.homedir(), '.codemoss', ...segments);
}

export function readCodemossConfigFile<T extends Record<string, any>>(filePath: string, fallback: T): T {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? { ...fallback, ...parsed } : fallback;
  } catch {
    return fallback;
  }
}

export function writeCodemossConfigFile(filePath: string, config: Record<string, any>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Best-effort on platforms that ignore mode.
  }
}

/** Strict JSON boundary for configuration changes. Do not fall back on damaged inputs. */
export function jsonObject(text: string, label: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ConfigError(`Invalid JSON in ${label}.`);
  }
  if (!isRecord(value)) throw new ConfigError(`Expected a JSON object in ${label}.`);
  return value;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
