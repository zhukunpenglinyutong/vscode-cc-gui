import { fileURLToPath } from 'node:url';
import { loadChangelog } from './extract-changelog.mjs';

const root = fileURLToPath(new URL('../webview/', import.meta.url));
const packages = ['react', 'react-dom', 'react-i18next', '@testing-library/react', 'vitest'];
export default {
  root,
  plugins: [{ name: 'ccgui-vscode-changelog', enforce: 'pre', load: loadChangelog }],
  resolve: { alias: Object.fromEntries(packages.map(name => [name, root + 'node_modules/' + name])) },
  test: {
    environment: 'happy-dom',
    setupFiles: ['./vitest-setup.ts'],
    include: ['../vscode-webview/**/*.test.{ts,tsx}'],
    globals: true,
  },
};
