import { existsSync } from 'fs';
import { createHash } from 'crypto';
import type { Memento } from 'vscode';
import { codemossConfigPath, readCodemossConfigFile } from './codemossJsonStore';
import { isRuntimeProvider } from '../../cli/cliTools';
import { isValidSessionId } from './historyEntrypoint';

type Favorite = { favoritedAt: number };
type Annotations = Record<string, { title?: string | null; generated?: string; favorite?: Favorite | null }>;
export type AnnotationAction = 'generate_title' | 'update_history_title' | 'delete_history_title' | 'toggle_favorite';

export function parseAnnotation(content: string) {
  const input: unknown = content.startsWith('{') ? JSON.parse(content) : { sessionId: content };
  if (!input || typeof input !== 'object' || !('sessionId' in input)) throw new Error('Invalid session');
  const id = input.sessionId;
  if (typeof id !== 'string' || !isValidSessionId(id)) throw new Error('Invalid session');
  const provider = 'provider' in input ? input.provider : undefined;
  const listId = 'listId' in input ? input.listId : undefined;
  if (provider !== undefined && (typeof provider !== 'string' || !isRuntimeProvider(provider))) {
    throw new Error('Unknown provider');
  }
  if (listId !== undefined && (typeof listId !== 'string' || !isValidSessionId(listId))) {
    throw new Error('Invalid list');
  }
  const title = 'title' in input ? input.title : 'customTitle' in input ? input.customTitle : undefined;
  return { id, provider, listId, title };
}

/**
 * Existing titles and the favorites shared with other IDEs only have a bare ID.
 * Read them as defaults. Never erase a potential namesake in another project.
 */
export class HistoryAnnotations {
  private readonly key: string;
  private readonly scoped: Annotations;

  constructor(private readonly storage: Memento, workspace: string, provider: string) {
    const scope = createHash('sha256').update(JSON.stringify([workspace, provider])).digest('hex');
    this.key = 'ccg.historyAnnotations.' + scope;
    this.scoped = { ...storage.get<Annotations>(this.key, {}) };
  }

  read() {
    const generatedTitles: Record<string,string> = {};
    const vscTitles = { ...this.storage.get<Record<string, string>>('ccg.historyTitles', {}) };
    const file = codemossConfigPath('favorites.json');
    const favorites = existsSync(file)
      ? readCodemossConfigFile<Record<string, Favorite>>(file, {})
      : { ...this.storage.get<Record<string, Favorite>>('ccg.historyFavorites', {}) };
    for (const [id, fields] of Object.entries(this.scoped)) {
      if (typeof fields.generated === 'string') generatedTitles[id] = fields.generated;
      if (fields.title !== undefined) vscTitles[id] = fields.title ?? '';
      if (fields.favorite === null) delete favorites[id];
      else if (fields.favorite) favorites[id] = fields.favorite;
    }
    return { vscTitles, favorites, generatedTitles };
  }

  async clear(ids: string[]): Promise<void> {
    if (!ids.some(id => Object.prototype.hasOwnProperty.call(this.scoped, id))) return;
    for (const id of ids) delete this.scoped[id];
    await this.storage.update(this.key, this.scoped);
  }

  async apply(action: AnnotationAction, { id, title }: ReturnType<typeof parseAnnotation>) {
    const fields = { ...this.scoped[id] };
    if (action === 'toggle_favorite') {
      fields.favorite = this.read().favorites[id] ? null : { favoritedAt: Date.now() };
    } else if (action === 'delete_history_title') {
      fields.title = null;
    } else {
      if (typeof title !== 'string' || !title.trim()) throw new Error('Invalid title');
      if (action === 'generate_title') fields.generated = title;
      else fields.title = title;
    }
    await this.storage.update(this.key, { ...this.scoped, [id]: fields });
    return { sessionId: id, title: fields.title, isFavorited: !!fields.favorite };
  }
}
