import { fileURLToPath } from 'node:url';
import { changelogPages } from '../webview/scripts/changelogPages.ts';
import { changelog } from './extract-changelog.mjs';

const root = fileURLToPath(new URL('../webview/', import.meta.url));
const packages = ['react', 'react-dom', 'react-i18next', '@testing-library/react', 'vitest'];
export default {
  root,
  plugins: [changelogPages(changelog)],
  resolve: { alias: Object.fromEntries(packages.map(name => [name, root + 'node_modules/' + name])) },
  test: {
    environment: 'happy-dom',
    setupFiles: ['./vitest-setup.ts'],
    include: ['../vscode-webview/**/*.test.{ts,tsx}'],
    globals: true,
  },
};
