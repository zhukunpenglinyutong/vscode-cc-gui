import { getStaticTOMLValue, parseTOML, type AST } from 'toml-eslint-parser';
import { ConfigError } from './configTransaction.ts';
import { ProviderConflict } from './providerChanges.ts';

export const codexToolKeys: ReadonlySet<string> = new Set(['mcp_servers', 'skills', 'notify', 'hooks']);

export function hasCodexTools(config: Record<string, unknown>) {
  return Object.keys(config).some(key => codexToolKeys.has(key));
}

// A table alone does not select its endpoint. Do not silently route its key to OpenAI.
export function hasAmbiguousCodexRoute(config: Record<string, unknown>) {
  return 'model_providers' in config && !config.model_provider && !config.openai_base_url;
}

const preferenceKeys = ['model', 'model_reasoning_effort', 'disable_response_storage'];
const rootKeys = new Set([...preferenceKeys, 'model_provider', 'openai_base_url']);
const routeKeys = new Set([
  'name', 'base_url', 'env_key', 'wire_api', 'requires_openai_auth', 'experimental_bearer_token',
  'supports_websockets', 'request_max_retries', 'stream_max_retries', 'stream_idle_timeout_ms',
  'http_headers', 'env_http_headers', 'query_params',
]);

type Fields = Map<string, AST.TOMLKeyValue>;
type Edit = { range: [number, number]; replacement: string };

function managedFields(nodes: AST.TOMLKeyValue[], allowed: Set<string>): Fields {
  const result: Fields = new Map();
  for (const node of nodes) {
    const keys = getStaticTOMLValue(node.key);
    if (!allowed.has(keys[0])) continue;
    if (keys.length !== 1) throw new ConfigError('Unsupported dotted key in Codex provider configuration.');
    result.set(keys[0], node);
  }
  return result;
}

function parse(source: string) {
  try {
    const ast = parseTOML(source, { tomlVersion: '1.0' });
    const entries = ast.body[0].body;
    const root = managedFields(entries.filter((e): e is AST.TOMLKeyValue => e.type === 'TOMLKeyValue'), rootKeys);
    const routes = new Map<string, AST.TOMLTable>();
    for (const entry of entries) {
      if (entry.type === 'TOMLKeyValue') {
        if (getStaticTOMLValue(entry.key)[0] === 'model_providers') throw new ConfigError('Use [model_providers.id] tables.');
        continue;
      }
      const [group, id, nested] = entry.resolvedKey;
      if (group !== 'model_providers') continue;
      if (entry.kind !== 'standard' || typeof id !== 'string' || nested !== undefined) {
        throw new ConfigError('Unsupported Codex provider table. Use [model_providers.id].');
      }
      routes.set(id, entry);
    }
    const provider = root.get('model_provider')?.value;
    if (provider && (provider.type !== 'TOMLValue' || provider.kind !== 'string' || !provider.value.trim())) {
      throw new ConfigError('Invalid Codex model_provider.');
    }
    const id = provider?.value;
    const table = id ? routes.get(id) : undefined;
    const fields = managedFields(table?.body ?? [], routeKeys);
    return { source, root, id, routes, table, fields };
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError('Invalid Codex config.toml. Check the TOML syntax and duplicate keys.');
  }
}
type Document = ReturnType<typeof parse>;

function raw(doc: Document, node: AST.TOMLKeyValue): string {
  return doc.source.slice(...node.value.range);
}

function ensureOwnedRoute(current: Document, previous: Document, next: Document): void {
  const conflict = () => new ProviderConflict('Write conflict in config.toml. Check the local Codex provider and endpoint.');
  // A model-only fragment can still send its new key to an inherited endpoint.
  for (const key of ['model_provider', 'openai_base_url']) {
    const existing = current.root.get(key);
    const owned = previous.root.get(key);
    if (existing && (!owned || raw(previous, owned) !== raw(current, existing))) throw conflict();
  }

  if (!next.id) return;
  const table = current.routes.get(next.id);
  if (!table) return;
  if (next.id !== previous.id || !previous.table) throw conflict();
  // A same-ID table may have acquired an external token, auth header or endpoint.
  for (const [key, existing] of managedFields(table.body, routeKeys)) {
    const owned = previous.fields.get(key);
    if (!owned || raw(previous, owned) !== raw(current, existing)) throw conflict();
  }
}

function mergeFields(
  current: Document, present: Fields, next: Document, desired: Fields,
  previous: Document, owned: Fields, edits: Edit[],
) {
  const additions: string[] = [];
  const preserved: string[] = [];
  for (const key of new Set([...desired.keys(), ...owned.keys()])) {
    const existing = present.get(key);
    const incoming = desired.get(key);
    const old = owned.get(key);
    if (!existing) {
      if (incoming) additions.push(next.source.slice(...incoming.range));
      continue;
    }
    const unchanged = old && raw(previous, old) === raw(current, existing);
    // Remaining unowned fields are preferences set by the user.
    if (!unchanged) {
      if (incoming) preserved.push(key);
      continue;
    }
    edits.push(incoming
      ? { range: existing.value.range, replacement: raw(next, incoming) }
      : { range: existing.range, replacement: '' });
  }
  return { additions, preserved };
}

function removePreviousRoute(current: Document, previous: Document, next: Document, edits: Edit[]): void {
  if (!previous.id || previous.id === next.id) return;
  const table = current.routes.get(previous.id);
  if (!table || !previous.table) return;
  // Only remove the table we actually wrote, preserving manual extensions.
  const existing = managedFields(table.body, routeKeys);
  if (existing.size !== table.body.length || existing.size !== previous.fields.size) return;
  for (const [key, value] of previous.fields) {
    const present = existing.get(key);
    if (!present || raw(current, present) !== raw(previous, value)) return;
  }
  edits.push({ range: table.range, replacement: '' });
}

function mergeRoute(current: Document, previous: Document, next: Document, edits: Edit[], newline: string): void {
  if (!next.id || !next.table) return;
  const table = current.routes.get(next.id);
  const existing = managedFields(table?.body ?? [], routeKeys);
  const owned = previous.id === next.id ? previous.fields : new Map();
  const { additions } = mergeFields(current, existing, next, next.fields, previous, owned, edits);
  if (!table) {
    additions.unshift('[' + next.source.slice(...next.table.key.range) + ']');
  }
  if (!additions.length) return;
  const offset = table?.range[1] ?? current.source.length;
  const prefix = offset && !current.source.slice(0, offset).endsWith('\n') ? newline : '';
  edits.push({ range: [offset, offset], replacement: prefix + additions.join(newline) + newline });
}

function validateProviderFields(next: Document) {
  if (![...next.root.keys()].some(k => ['model', 'model_provider', 'openai_base_url'].includes(k))) {
    throw new ConfigError('Codex provider has no model or routing fields.');
  }
  for (const [key, node] of next.root) {
    const expectedKind = key === 'disable_response_storage' ? 'boolean' : 'string';
    if (node.value.type !== 'TOMLValue' || node.value.kind !== expectedKind) {
      throw new ConfigError('Invalid Codex provider options.');
    }
  }
  if (next.id && !next.table && next.id !== 'openai') throw new ConfigError('Missing Codex provider table.');
  if (next.id === 'openai' && next.table) throw new ConfigError('Use a custom provider ID instead of the reserved openai table.');
  for (const key of ['base_url', 'env_key', 'experimental_bearer_token', 'name', 'wire_api']) {
    const value = next.fields.get(key)?.value;
    if (value && (value.type !== 'TOMLValue' || value.kind !== 'string' || !value.value.trim())) {
      throw new ConfigError('Invalid Codex provider route. Check the endpoint, name and credentials.');
    }
  }
  const auth = next.fields.get('requires_openai_auth')?.value;
  if (auth && (auth.type !== 'TOMLValue' || auth.kind !== 'boolean')) throw new ConfigError('Invalid requires_openai_auth.');
  return auth?.value;
}

function validateProvider(next: Document, hasCredentials: boolean): void {
  const requiresAuth = validateProviderFields(next);
  const explicitAuth = next.fields.has('env_key') || next.fields.has('experimental_bearer_token');
  const endpointNeedsKey = next.fields.has('base_url') && !explicitAuth && requiresAuth !== false;
  if (!hasCredentials && (requiresAuth || endpointNeedsKey || next.root.has('openai_base_url'))) {
    throw new ConfigError('Enter credentials for the selected Codex endpoint.');
  }
}

/** Patch only managed source ranges, preserving unrelated comments, spacing and tables byte-for-byte. */
export function mergeCodexToml(
  source: string, provider: string, previousProvider: string, hasCredentials: boolean, local: readonly string[] = [],
) {
  const current = parse(source);
  const next = parse(provider);
  const previous = parse(previousProvider);
  if (provider) validateProvider(next, hasCredentials);
  if (provider || previousProvider) ensureOwnedRoute(current, previous, next);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const edits: Edit[] = [];
  const owned = new Map(previous.root);
  for (const key of preferenceKeys) {
    if (local.includes(key)) owned.delete(key);
  }
  const { additions, preserved } = mergeFields(current, current.root, next, next.root, previous, owned, edits);
  removePreviousRoute(current, previous, next, edits);
  mergeRoute(current, previous, next, edits, newline);
  let result = source;
  for (const { range: [start, end], replacement } of edits.sort((a, b) => b.range[0] - a.range[0])) {
    result = result.slice(0, start) + replacement + result.slice(end);
  }
  if (additions.length) result = additions.join(newline) + newline + result;
  const merged = parse(result);
  if (previous.id && !next.id && merged.id === previous.id) throw new ProviderConflict('Write conflict in Codex routing.');
  return { content: result, preserved };
}

/** Only expose the model and the selected route. Never send auth tables or
 * arbitrary source text to a provider editor. Keep comments and extra keys. */
export function editableCodexRoute(source: string) {
  const doc = parse(source);
  validateProviderFields(doc);
  const model = doc.root.get('model');
  const url = doc.table ? doc.fields.get('base_url') : doc.root.get('openai_base_url');
  const text = (field?: AST.TOMLKeyValue) => {
    if (!field) return '';
    if (field.value.type !== 'TOMLValue' || field.value.kind !== 'string') throw new ConfigError('Invalid field.');
    return field.value.value;
  };
  function update(nextModel: string, endpoint: string) {
    const edits: Edit[] = [];
    const prefix: string[] = [];
    function field(value: string, key: string, current?: AST.TOMLKeyValue, table?: AST.TOMLTable) {
      if (value === text(current)) return;
      if (current) {
        edits.push(value ? { range: current.value.range, replacement: JSON.stringify(value) }
          : { range: current.range, replacement: '' });
      } else if (value) {
        const line = key + ' = ' + JSON.stringify(value);
        if (!table) prefix.push(line);
        else edits.push({ range: [table.range[1], table.range[1]], replacement: '\n' + line + '\n' });
      }
    }
    field(nextModel, 'model', model);
    field(endpoint, doc.table ? 'base_url' : 'openai_base_url', url, doc.table);
    let result = source;
    for (const edit of edits.sort((a,b) => b.range[0] - a.range[0])) {
      result = result.slice(0, edit.range[0]) + edit.replacement + result.slice(edit.range[1]);
    }
    return prefix.length ? prefix.join('\n') + '\n' + result : result;
  }
  return { model: text(model), endpoint: text(url), update };
}
