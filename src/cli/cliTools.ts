/**
 * Headless CLI tools shown under Settings → Provider Management → CLI.
 * Detection only — the plugin never auto-installs these binaries.
 */

export type CliToolId = 'grok' | 'kimi' | 'opencode' | 'pi' | 'omp' | 'dsh' | 'zcode' | 'minimax' | 'gemini';

export type RuntimeProviderId = 'claude' | 'codex' | CliToolId;

export interface CliToolStatus {
  id: CliToolId;
  name: string;
  binaryName: string;
  installed: boolean;
  version?: string;
  path?: string;
  error?: string;
}

export interface CliToolDefinition {
  id: CliToolId;
  displayName: string;
  binaryName: string;
  /** Secondary command name to probe when the primary one is not found
   *  (e.g. MiniMax Code: `minimax` from the official installer, `mcode` from npm). */
  altBinaryName?: string;
  envKeys: string[];
  runtime: 'daemon' | 'once';
  history: 'files' | 'rpc' | 'sqlite' | 'mixed';
  approval: 'interactive' | 'policy' | 'native' | 'omp';
  modes: readonly string[];
  attachments: 'images';
  quota: boolean;
}

const interactive = ['default', 'acceptEdits', 'bypassPermissions'];

export const CLI_TOOL_DEFINITIONS: CliToolDefinition[] = [
  {
    id: 'grok',
    displayName: 'Grok CLI',
    binaryName: 'grok',
    envKeys: ['GROK_BIN', 'GROK_PATH', 'GROK_CLI_PATH'],
    runtime: 'daemon', history: 'files', approval: 'interactive', modes: interactive,
    attachments: 'images', quota: true,
  },
  {
    id: 'kimi',
    displayName: 'Kimi CLI',
    binaryName: 'kimi',
    envKeys: ['KIMI_BIN', 'KIMI_PATH', 'KIMI_CLI_PATH', 'KIMI_CODE_BIN'],
    runtime: 'once', history: 'files', approval: 'native', modes: ['default'],
    attachments: 'images', quota: false,
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    binaryName: 'opencode', altBinaryName: 'opencode-cli',
    envKeys: ['OPENCODE_BIN', 'OPENCODE_PATH', 'OPENCODE_CLI_PATH'],
    runtime: 'once', history: 'mixed', approval: 'policy', modes: ['default', 'bypassPermissions'],
    attachments: 'images', quota: false,
  },
  {
    id: 'pi',
    displayName: 'PI CLI',
    binaryName: 'pi',
    envKeys: ['PI_BIN', 'PI_PATH', 'PI_CLI_PATH'],
    runtime: 'once', history: 'files', approval: 'native', modes: ['default'],
    attachments: 'images', quota: false,
  },
  {
    id: 'omp',
    displayName: 'OMP CLI',
    binaryName: 'omp',
    envKeys: ['OMP_BIN', 'OMP_PATH', 'OMP_CLI_PATH'],
    runtime: 'once', history: 'files', approval: 'omp', modes: ['default'],
    attachments: 'images', quota: true,
  },
  {
    id: 'dsh',
    displayName: 'DeepSeek Harness',
    binaryName: 'dsh',
    envKeys: ['DSH_BIN', 'DSH_PATH', 'DSH_CLI_PATH'],
    runtime: 'once', history: 'rpc', approval: 'interactive', modes: ['default'],
    attachments: 'images', quota: false,
  },
  {
    id: 'zcode',
    displayName: 'ZCode',
    // No PATH binary: the app-server entry (zcode.cjs) lives inside the
    // desktop app bundle; the upstream resolver probes the bundle locations.
    binaryName: 'zcode',
    envKeys: ['ZCODE_CLI_PATH', 'ZCODE_PATH'],
    runtime: 'daemon', history: 'rpc', approval: 'interactive', modes: interactive,
    attachments: 'images', quota: false,
  },
  {
    id: 'minimax',
    displayName: 'MiniMax Code',
    binaryName: 'minimax',
    // Official installer exposes `minimax`; npm global installs expose `mcode`.
    altBinaryName: 'mcode',
    envKeys: ['MINIMAX_BIN', 'MINIMAX_PATH', 'MINIMAX_CLI_PATH', 'MCODE_BIN'],
    runtime: 'once', history: 'mixed', approval: 'policy', modes: interactive,
    attachments: 'images', quota: false,
  },
  {
    id: 'gemini', displayName: 'Antigravity', binaryName: 'agy',
    envKeys: ['GEMINI_BIN', 'GEMINI_PATH', 'GEMINI_CLI_PATH'],
    runtime: 'daemon', history: 'sqlite', approval: 'interactive',
    modes: [...interactive, 'auto', 'plan'], attachments: 'images', quota: true,
  },
];

export function isCliOnlyProvider(id: string | null | undefined): id is CliToolId {
  return !!id && !!getCliToolDefinition(id);
}

export function isRuntimeProvider(id: string | null | undefined): id is RuntimeProviderId {
  return id === 'claude' || id === 'codex' || isCliOnlyProvider(id);
}

export function hasLocalHistorySupport(id: string | null | undefined): boolean {
  return id === 'claude' || id === 'codex' || (!!id && !!getCliToolDefinition(id)?.history);
}

export function getCliToolDefinition(id: string): CliToolDefinition | undefined {
  return CLI_TOOL_DEFINITIONS.find((tool) => tool.id === id);
}

// Add a provider here only when its host and Webview adapters are both connected.
const preview = new Set<CliToolId>(['grok', 'zcode', 'kimi', 'opencode', 'pi', 'omp', 'dsh', 'minimax', 'gemini']);

export function cliEnabled(id: string): id is CliToolId {
  return isCliOnlyProvider(id) && preview.has(id);
}

export function previewCliModes() {
  return Object.fromEntries(CLI_TOOL_DEFINITIONS.filter(t => preview.has(t.id)).map(t => [t.id, t.modes]));
}

export function validCliModel(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s\x00-\x1f]{1,256}$/.test(value)
    && !value.startsWith('-') && !/\[1m\]$/i.test(value);
}
