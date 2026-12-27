import { defineConfig } from 'vitest/config';
import { changelogPages } from './scripts/changelogPages';

export default defineConfig({
  // Match the production Webview when a menu imports VS Code settings adapters.
  resolve: { dedupe: ['react', 'react-dom', 'react-i18next'] },
  plugins: [changelogPages()],
  test: {
    environment: 'happy-dom',
    setupFiles: ['./vitest-setup.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    globals: true,
  },
});
