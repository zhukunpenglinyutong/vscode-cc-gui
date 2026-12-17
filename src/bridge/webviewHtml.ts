import { getKnownDshPresetIds } from '../../ai-bridge/services/dsh/preset-overlay.js';
import { previewCliModes, type RuntimeProviderId } from '../cli/cliTools';
import { randomBytes } from 'crypto';
import type { LanguageConfigPayload } from '../language';
import type { SessionTemplate } from '../sessionTemplate';
import { pageBootstrap } from './pageBootstrap';

interface PageSeed {
  panelId: string;
  restoredProvider?: RuntimeProviderId;
  display?: { chatZoom?: number; fontSizeLevel?: number };
  language: LanguageConfigPayload;
  dark: boolean;
  ultracode?: boolean;
  template?: SessionTemplate;
}

export function webviewHtml(index: string, uri: string, source: string, seed: PageSeed) {
  const nonce = randomBytes(24).toString('base64');
  const csp = [
    "default-src 'none'", "script-src 'nonce-" + nonce + "' " + source,
    "style-src 'unsafe-inline' " + source, 'font-src ' + source + ' data:',
    'img-src ' + source + ' data: blob:', 'worker-src blob:', 'connect-src ' + source,
  ].join('; ');
  const { template, language, dark, panelId } = seed;
  const serialize = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c');
  const bootstrap = `<meta http-equiv="Content-Security-Policy" content="${csp}">
    <script nonce="${nonce}">
      (function() {
        window.__ccguiDisplay = ${serialize(seed.display ?? {})};
        window.__pendingLanguageConfig = ${serialize(language)};
        window.__INITIAL_IDE_THEME__ = ${serialize(dark ? 'dark' : 'light')};
        window.__ccguiUltracodeSupported = ${serialize(seed.ultracode === true)};
        window.__INITIAL_DSH_PRESETS__ = ${serialize(getKnownDshPresetIds())};
        window.__ccguiCliModes = ${serialize(previewCliModes())};
        window.__INITIAL_TAB_PROVIDER__ = ${serialize(seed.restoredProvider ?? 'claude')};
        window.__INITIAL_TAB_MODEL__ = ${serialize(template?.model ?? '')};
        window.__INITIAL_TAB_REASONING_EFFORT__ = ${serialize(template?.reasoningEffort ?? null)};
        window.__CCGUI_DRAFT_CACHE_KEY__ = ${serialize(panelId)};
        window.__CCGUI_PAGE_CONTEXT_READY__ = true;
${pageBootstrap}
      })();
    </script>`;
  // Module imports and split CSS resolve relative to their own resource URI.
  return index.replace(/(src|href)="\.\/assets\//g, (_, attr) => attr + '="' + uri + '/assets/')
    .replace('<head>', () => '<head>' + bootstrap);
}
