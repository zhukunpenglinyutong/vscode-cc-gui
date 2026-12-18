import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Match the production Webview when a menu imports VS Code settings adapters.
  resolve: { dedupe: ['react', 'react-dom', 'react-i18next'] },
  test: {
    environment: 'happy-dom',
    setupFiles: ['./vitest-setup.ts'],
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    globals: true,
  },
});
