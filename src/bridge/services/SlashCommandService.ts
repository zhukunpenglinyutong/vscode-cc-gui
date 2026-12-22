import * as fs from 'fs';
import { createHash } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { BridgeMessage, RuntimeProviderId } from '../types';
import type { ChatBinding } from './ChatSessions';
import { requestObject } from './chatRequest';
import { inWorkspace, trustedClaudeDirectory } from './ClaudeRuntime';
import { codexConfigDirectory } from './CodexSettingsStore';
import { disabledCodexSkillPaths } from './ecosystem/skills';

export interface SlashCommand {
  name: string;
  description: string;
  source: string;
}

interface SkillSource {
  path: string;
  digest: string;
}

const CLAUDE_BUILTIN_COMMANDS: SlashCommand[] = [
  { name: '/compact', description: 'Summarize conversation to free context', source: 'builtin' },
  { name: '/context', description: 'Visualize current context usage as a colored grid', source: 'builtin' },
  { name: '/goal', description: 'Keep working across turns until the goal condition is met', source: 'builtin' },
  { name: '/init', description: 'Initialize a new CLAUDE.md file with codebase documentation', source: 'builtin' },
  { name: '/plan', description: 'Switch to plan mode', source: 'builtin' },
  { name: '/resume', description: 'Resume a previous conversation', source: 'builtin' },
  { name: '/review', description: 'Review a pull request', source: 'builtin' },
  { name: '/batch', description: 'Execute large-scale changes in parallel across isolated worktrees', source: 'bundled' },
  { name: '/claude-api', description: 'Build apps with the Claude API or Anthropic SDK', source: 'bundled' },
  { name: '/debug', description: 'Enable debug logging and diagnose session issues', source: 'bundled' },
  { name: '/loop', description: 'Run a prompt or command on a recurring interval', source: 'bundled' },
  { name: '/simplify', description: 'Review changed code for reuse, quality, and efficiency', source: 'bundled' },
  { name: '/update-config', description: 'Configure settings.json (hooks, permissions, env vars)', source: 'bundled' },
];

const CODEX_BUILTIN_COMMANDS: SlashCommand[] = [
  { name: '/compact', description: 'Summarize conversation to free tokens', source: 'builtin' },
  { name: '/diff', description: 'Show pending changes diff including untracked files', source: 'builtin' },
  { name: '/init', description: 'Generate an AGENTS.md scaffold', source: 'builtin' },
  { name: '/plan', description: 'Switch to plan mode', source: 'builtin' },
  { name: '/review', description: 'Review working tree changes', source: 'builtin' },
];

const CLAUDE_CLI_BUILTINS = new Set([
  ...CLAUDE_BUILTIN_COMMANDS.map((command) => command.name),
  '/bug',
  '/clear',
  '/config',
  '/cost',
  '/doctor',
  '/help',
  '/login',
  '/logout',
  '/memory',
  '/model',
  '/pr-comments',
  '/status',
  '/terminal',
  '/vim',
]);

const MAX_COMMAND_SCAN_DEPTH = 10;
const MAX_CODEX_REPO_SCAN_LEVELS = 3;

// The composer inserts the command verbatim, with arguments after the first space.
function isClaudeCommand(name: string) {
  return /^\/[^/\\\s]+$/u.test(name) && name !== '/.' && name !== '/..';
}

export class SlashCommandService {
  // A page can keep its picker across same-provider session changes. Keep only
  // the source identity on the host, never skill paths or bodies in the menu.
  private readonly displayedSkills = new WeakMap<ChatBinding['page'], Map<string, SkillSource>>();

  constructor(
    private readonly getWorkspacePath: () => string,
    private readonly getActiveProvider: () => RuntimeProviderId,
    private readonly log: vscode.OutputChannel,
    private readonly isCodexLocalConfigAuthorized: () => boolean = () => false,
    private readonly claudeDirectory: () => string = () => path.join(os.homedir(), '.claude'),
  ) {}

  private location(binding?: ChatBinding) {
    if (!binding) return { cwd: this.getWorkspacePath() };
    const cwd = trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
    return cwd ? { cwd, workspace: fs.realpathSync(binding.workspace) } : undefined;
  }

  // The native catalog owns path grants. This fallback supplies command text only.
  scanCodex({ webview, content }: BridgeMessage, binding: ChatBinding): boolean {
    const requestId = requestObject(content)?.requestId;
    if (binding.provider !== 'codex' || binding.page.view !== webview ||
        typeof requestId !== 'string' || !/^[\w.-]{1,160}$/.test(requestId)) return false;
    const root = this.location(binding);
    if (!root) return false;
    try {
      const commands = this.getCodexSkills(root.cwd, root.workspace);
      webview.postMessage({ type: 'update_dollar_commands', content: JSON.stringify({ requestId, commands }) });
      return true;
    } catch {
      webview.postMessage({ type: 'update_dollar_commands', content: JSON.stringify({ requestId, error: 'scan_failed' }) });
      return false;
    }
  }

  refresh(webview: vscode.Webview, provider = this.getActiveProvider(), binding?: ChatBinding): void {
    const root = this.location(binding);
    if (!root) return;
    let commands: SlashCommand[] = [];
    if (provider === 'claude') {
      const menu = this.claudeMenu(root.cwd, root.workspace);
      commands = menu.commands;
      if (binding) this.displayedSkills.set(binding.page, menu.sources);
    } else {
      if (binding) this.displayedSkills.delete(binding.page);
      if (provider === 'codex') commands = this.mergeCommands(CODEX_BUILTIN_COMMANDS, this.scanCodexPromptsAsCommands());
    }

    webview.postMessage({ type: 'update_slash_commands', content: JSON.stringify(commands) });

    // A bound page requests a numbered fallback on demand. Even an empty
    // Claude push could suppress a later lookup when switching to Codex.
    if (binding) return;
    if (provider === 'codex') {
      const codexSkills = this.getCodexSkills(root.cwd);
      webview.postMessage({ type: 'update_dollar_commands', content: JSON.stringify(codexSkills) });
      this.log.appendLine(`[BRIDGE] Slash commands refreshed: ${commands.length}; Codex skills: ${codexSkills.length}`);
    } else {
      webview.postMessage({ type: 'update_dollar_commands', content: JSON.stringify([]) });
      this.log.appendLine(`[BRIDGE] Slash commands refreshed: ${commands.length}`);
    }
  }

  /** null leaves a CLI command intact. false rejects a changed selection. */
  expandSkillCommand(text: string, provider: RuntimeProviderId, binding?: ChatBinding): string | null | false {
    if (provider !== 'claude') return null;
    const trimmed = text.trim();
    if (!trimmed.startsWith('/')) return null;

    const spaceIdx = trimmed.indexOf(' ');
    const commandName = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
    const userArgs = spaceIdx === -1 ? '' : trimmed.slice(spaceIdx + 1).trim();

    if (!isClaudeCommand(commandName)) return null;
    if (CLAUDE_CLI_BUILTINS.has(commandName)) return null;

    const displayed = binding && this.displayedSkills.get(binding.page);
    try {
      const root = this.location(binding);
      if (!root) return false;
      const selected = (displayed ?? this.claudeMenu(root.cwd, root.workspace).sources).get(commandName);
      if (!selected) return null;
      // Recheck only the displayed winner. Searching for another match here
      // could silently replace a deleted or hidden skill with a parent's body.
      const folder = path.dirname(selected.path);
      if (!this.claudeDirs('skills', root.cwd, root.workspace).includes(path.dirname(folder))
        || !fs.lstatSync(folder).isDirectory() || this.findSkillMarkdown(folder) !== selected.path) return false;
      const current = this.readSkill(selected.path, this.activeFile());
      if (!current || this.skillDigest(current) !== selected.digest) return false;
      return this.expandMarkdownBody(current.raw, userArgs);
    } catch {
      // The workspace or configuration root may have disappeared since refresh.
      return false;
    }
  }

  private activeFile(): string {
    const uri = vscode.window.activeTextEditor?.document.uri;
    return uri?.scheme === 'file' ? uri.fsPath : '';
  }

  private skillDigest(skill: { path: string; raw: string }) {
    return createHash('sha256').update(fs.realpathSync(skill.path)).update('\0').update(skill.raw).digest('hex');
  }

  private claudeMenu(cwd: string, workspace?: string) {
    const currentFile = this.activeFile();
    const commands = this.mergeCommands(
      CLAUDE_BUILTIN_COMMANDS,
      ...this.claudeDirs('commands', cwd, workspace).map(dir => this.scanCommandsAsCommands(dir, 'local')),
    );
    const reserved = new Set([...CLAUDE_CLI_BUILTINS, ...commands.map(command => command.name.toLowerCase())]);
    const sources = new Map<string, SkillSource>();
    for (const dir of this.claudeDirs('skills', cwd, workspace)) {
      for (const skill of this.scanSkills(dir, currentFile)) {
        const name = '/' + skill.name;
        const key = name.toLowerCase();
        if (!isClaudeCommand(name) || reserved.has(key) || sources.has(key)) continue;
        commands.push({ name, description: skill.description, source: 'local' });
        sources.set(key, { path: skill.path, digest: this.skillDigest(skill) });
      }
    }
    return { commands, sources };
  }

  private claudeDirs(folder: 'commands' | 'skills', cwd: string, workspace?: string): string[] {
    const local = this.walkWorkspaceAncestors(cwd, workspace)
      .map(dir => path.join(dir, '.claude', folder))
      .filter(dir => fs.existsSync(dir) && (!workspace || inWorkspace(workspace, fs.realpathSync(dir))));
    const global = path.join(this.claudeDirectory(), folder);
    if (fs.existsSync(global)) local.push(global);
    return this.unique(local);
  }

  private walkWorkspaceAncestors(cwd: string, workspace?: string): string[] {
    const dirs: string[] = [];
    const home = path.resolve(os.homedir());
    let current = path.resolve(cwd || this.getWorkspacePath() || home);
    while (current && !dirs.includes(current)) {
      dirs.push(current);
      if (current === workspace || current === home || path.dirname(current) === current) {
        break;
      }
      current = path.dirname(current);
    }
    return dirs;
  }

  private scanCommandsAsCommands(dir: string, source: string): SlashCommand[] {
    const commands: SlashCommand[] = [];
    if (!fs.existsSync(dir)) return commands;
    this.scanCommandsRecursive(dir, dir, source, commands, 0);
    return commands;
  }

  private scanCommandsRecursive(
    dir: string,
    baseDir: string,
    source: string,
    commands: SlashCommand[],
    depth: number,
  ): void {
    if (depth > MAX_COMMAND_SCAN_DEPTH) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    const hasSkillMd = entries.some((entry) => entry.isFile() && entry.name.toLowerCase() === 'skill.md');
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
        const namespace = this.commandNamespace(fullPath, baseDir);
        const baseName = entry.name.replace(/\.md$/i, '');
        const name = namespace ? `/${namespace}:${baseName}` : `/${baseName}`;
        if (!isClaudeCommand(name)) continue;
        commands.push({
          name,
          description: this.extractCommandDescription(fullPath),
          source,
        });
      } else if (entry.isDirectory() && !hasSkillMd) {
        this.scanCommandsRecursive(fullPath, baseDir, source, commands, depth + 1);
      }
    }
  }

  private *scanSkills(dir: string, currentFilePath: string, disabledSkillPaths?: Set<string>) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      const skillDir = path.join(dir, entry.name);
      const skillMd = this.findSkillMarkdown(skillDir);
      if (!skillMd) continue;
      if (disabledSkillPaths?.has(path.resolve(skillMd))) continue;
      const skill = this.readSkill(skillMd, currentFilePath);
      if (skill) yield skill;
    }
  }

  private getCodexSkills(cwd: string, workspace?: string): SlashCommand[] {
    const disabledSkillPaths = this.isCodexLocalConfigAuthorized() ? disabledCodexSkillPaths() : new Set<string>();
    const commands: SlashCommand[] = [];
    for (const dir of this.getCodexSkillScanDirs(cwd, workspace)) {
      for (const skill of this.scanSkills(dir, '', disabledSkillPaths)) {
        commands.push({ name: '$' + skill.name, description: skill.description, source: 'codex-skill' });
      }
    }
    return this.mergeCommands(commands);
  }

  private getCodexSkillScanDirs(cwd: string, workspace?: string): string[] {
    const dirs: string[] = [];
    const seen = new Set<string>();
    const add = (dirPath: string, root?: string) => {
      if (!dirPath) return;
      const normalized = path.resolve(dirPath);
      if (!fs.existsSync(normalized) || seen.has(normalized)) return;
      if (root && !inWorkspace(root, fs.realpathSync(normalized))) return;
      seen.add(normalized);
      dirs.push(normalized);
    };

    if (cwd) {
      const repoRoot = this.findRepoRoot(cwd);
      let current = path.resolve(cwd);
      const fsRoot = path.parse(current).root;
      let level = 0;
      while (level < MAX_CODEX_REPO_SCAN_LEVELS && current && current !== fsRoot) {
        add(path.join(current, '.agents', 'skills'), workspace);
        if (current === workspace || current === repoRoot) break;
        current = path.dirname(current);
        level += 1;
      }
      if (repoRoot) {
        add(path.join(repoRoot, '.agents', 'skills'), workspace);
      }
    }

    add(path.join(os.homedir(), '.agents', 'skills'));
    if (this.isCodexLocalConfigAuthorized()) {
      add(path.join(codexConfigDirectory(), 'skills'));
      add(path.join(codexConfigDirectory(), 'skills', '.system'));
    }
    return dirs;
  }

  private scanCodexPromptsAsCommands(): SlashCommand[] {
    const dir = path.join(os.homedir(), '.codex', 'prompts');
    if (!fs.existsSync(dir)) return [];
    return this.scanCommandsAsCommands(dir, 'user');
  }

  private findRepoRoot(cwd: string): string | null {
    let current = path.resolve(cwd);
    const fsRoot = path.parse(current).root;
    while (current && current !== fsRoot) {
      if (fs.existsSync(path.join(current, '.git'))) return current;
      current = path.dirname(current);
    }
    return null;
  }

  private findSkillMarkdown(skillDir: string): string | null {
    for (const name of ['SKILL.md', 'skill.md', 'Skill.md']) {
      const candidate = path.join(skillDir, name);
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  }

  private readSkill(filePath: string, currentFilePath: string) {
    try {
      if (!fs.lstatSync(filePath).isFile()) return;
      const raw = fs.readFileSync(filePath, 'utf8');
      const frontmatter = this.extractFrontmatter(raw);
      const name = this.frontmatterString(frontmatter, 'name') || path.basename(path.dirname(filePath));
      const userInvocableValue = this.frontmatterString(frontmatter, 'userInvocable')
        ?? this.frontmatterString(frontmatter, 'user-invocable');
      if (userInvocableValue?.toLowerCase() === 'false') return;
      const allowedTools = this.frontmatterList(frontmatter, 'allowed-tools')
        || this.frontmatterList(frontmatter, 'allowedTools')
        || [];
      if (!this.matchesAllowedTools(allowedTools, currentFilePath)) return;
      const description = this.frontmatterString(frontmatter, 'description') || this.firstBodyLine(raw);
      return { name, description, raw, path: filePath };
    } catch {
      // A file may disappear during scanning. A selected unreadable file fails verification.
      return;
    }
  }

  private expandMarkdownBody(raw: string, userArgs: string): string {
    let body = raw;
    if (raw.startsWith('---')) {
      const endFrontmatter = raw.indexOf('\n---', 3);
      if (endFrontmatter !== -1) {
        body = raw.slice(endFrontmatter + 4).trimStart();
      }
    }
    if (body.includes('$ARGUMENTS')) {
      return body.replace(/\$ARGUMENTS/g, userArgs);
    }
    return userArgs ? `${body}\n\n${userArgs}` : body;
  }

  private extractFrontmatter(raw: string): string {
    if (!raw.startsWith('---')) return '';
    const endFrontmatter = raw.indexOf('\n---', 3);
    if (endFrontmatter === -1) return '';
    return raw.slice(3, endFrontmatter);
  }

  private frontmatterString(frontmatter: string, key: string): string | null {
    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = frontmatter.match(new RegExp(`^${escapedKey}:(.*)$`, 'm'));
    if (!match) return null;
    return match[1].trim().replace(/^['"]|['"]$/g, '');
  }

  private frontmatterList(frontmatter: string, key: string): string[] | null {
    const inline = this.frontmatterString(frontmatter, key);
    if (inline) {
      if (inline.startsWith('[') && inline.endsWith(']')) {
        return inline.slice(1, -1).split(',').map((part) => part.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
      }
      return inline.split(',').map((part) => part.trim()).filter(Boolean);
    }

    const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const blockMatch = frontmatter.match(new RegExp(`^${escapedKey}:[ \\t]*\\r?\\n((?:[ \\t]+-[ \\t]+.+\\r?\\n?)+)`, 'm'));
    if (!blockMatch) return null;
    return blockMatch[1]
      .split('\n')
      .map((line) => line.trim().replace(/^-\s*/, '').replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
  }

  private matchesAllowedTools(allowedTools: string[], currentFilePath: string): boolean {
    if (!currentFilePath || allowedTools.length === 0) return true;
    const normalized = currentFilePath.replace(/\\/g, '/');
    return allowedTools.every((pattern) => {
      const trimmed = pattern.trim();
      if (!trimmed || !trimmed.startsWith('file:')) return true;
      const glob = trimmed.slice('file:'.length).replace(/\\/g, '/');
      return this.globToRegex(glob).test(normalized);
    });
  }

  private globToRegex(glob: string): RegExp {
    const escaped = glob
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*/g, '::DOUBLE_STAR::')
      .replace(/\*/g, '[^/]*')
      .replace(/::DOUBLE_STAR::/g, '.*');
    return new RegExp(`^${escaped}$`);
  }

  private extractCommandDescription(filePath: string): string {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const frontmatter = this.extractFrontmatter(raw);
      return this.frontmatterString(frontmatter, 'description')
        || this.frontmatterString(frontmatter, 'summary')
        || this.firstBodyLine(raw);
    } catch {
      return '';
    }
  }

  private firstBodyLine(raw: string): string {
    const body = raw.startsWith('---')
      ? raw.slice((raw.indexOf('\n---', 3) === -1 ? 0 : raw.indexOf('\n---', 3) + 4))
      : raw;
    return body
      .split('\n')
      .map((line) => line.replace(/^#+\s*/, '').trim())
      .find(Boolean) ?? '';
  }

  private commandNamespace(filePath: string, baseDir: string): string | null {
    const parent = path.dirname(path.resolve(filePath));
    const relative = path.relative(path.resolve(baseDir), parent);
    if (!relative || relative.startsWith('..')) return null;
    return relative.split(path.sep).filter(Boolean).join(':') || null;
  }

  private mergeCommands(...groups: SlashCommand[][]): SlashCommand[] {
    const merged = new Map<string, SlashCommand>();
    for (const group of groups) {
      for (const command of group) {
        if (!merged.has(command.name)) {
          merged.set(command.name, command);
        }
      }
    }
    return Array.from(merged.values());
  }

  private unique(values: string[]): string[] {
    return Array.from(new Set(values.filter(Boolean).map((value) => path.resolve(value))));
  }
}
