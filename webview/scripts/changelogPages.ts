import { createHash } from 'node:crypto';
import type { Plugin } from 'vite';
import { CHANGELOG_DATA } from '../src/version/changelog';

// Keep the latest release available without a round trip, including on Remote JCEF.
// Adjacent history pages share one asset. JSON reads can be retried after an I/O
// failure, unlike a failed dynamic import cached by Chromium for the tab's lifetime.
const GROUP_SIZE = 5;
const moduleId = 'virtual:changelog-pages';
function groupHistory(history: typeof CHANGELOG_DATA) {
  return Array.from({ length: Math.ceil(history.length / GROUP_SIZE) }, (_, i) => {
    const group = history.slice(i * GROUP_SIZE, (i + 1) * GROUP_SIZE);
    const source = JSON.stringify(group.map(({ content }) => content));
    const hash = createHash('sha256').update(source).digest('hex').slice(0, 16);
    return {
      name: `changelog-history-${hash}.json`,
      entries: group.map(({ version, date }) => ({ version, date })),
      source,
    };
  });
}

export const historyGroups = groupHistory(CHANGELOG_DATA.slice(1));

export function changelogPages(entries = CHANGELOG_DATA): Plugin {
  const [latest, ...history] = entries;
  const groups = entries === CHANGELOG_DATA ? historyGroups : groupHistory(history);
  let assetBase: string | undefined;
  return {
    name: 'changelog-pages',
    configResolved(config) {
      if (config.command === 'build') assetBase = config.base;
    },
    configureServer(server) {
      for (const { name, source } of groups) {
        server.middlewares.use('/assets/' + name, (_request, response) => {
          response.setHeader('Content-Type', 'application/json');
          response.end(source);
        });
      }
    },
    resolveId(id) {
      if (id === moduleId) return '\0' + id;
    },
    load(id) {
      if (id !== '\0' + moduleId) return;
      const pages = groups.map(({ name, source, entries }) => {
        const fileName = 'assets/' + name;
        if (assetBase) this.emitFile({ type: 'asset', fileName, source });
        return { url: assetBase === './' ? name : (assetBase ?? '/') + fileName, entries };
      });
      // The VS Code document and its script assets have different origins.
      // Resolve each history file beside the emitted module, within the existing CSP.
      const data = JSON.stringify({ latest, groups: pages });
      if (assetBase !== './') return `export default ${data};`;
      return `const notes = ${data};
        for (const page of notes.groups) page.url = new URL(page.url, import.meta.url).href;
        export default notes;`;
    },
  };
}
