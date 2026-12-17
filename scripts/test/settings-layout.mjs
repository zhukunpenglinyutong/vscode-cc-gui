// Run after npm run build:webview with Playwright Chromium installed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = createRequire(new URL('../../webview/package.json', import.meta.url))('playwright');
const dist = fileURLToPath(new URL('../../webview/dist/', import.meta.url));

function installMockHost({ language, theme }) {
  localStorage.setItem('language', language);
  localStorage.setItem('theme', theme);
  let state = {};
  window.__ccguiPageState = { getState: () => state, setState: next => { state = structuredClone(next); } };
  window.__ccguiBinding = 1;
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'sample';
  window.__INITIAL_TAB_PROVIDER__ = 'claude';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  window.__ccguiRequest = async line => {
    if (line.startsWith('advanced_settings:')) {
      const request = JSON.parse(line.slice(line.indexOf(':') + 1));
      window.postMessage({ ...request, type: 'advanced_settings_result', ok: true, revision: 'test',
        values: { allow: ['Read'], ask: [], deny: [] } }, '*');
    }
    if (line.startsWith('basic_settings:')) {
      const request = JSON.parse(line.slice(line.indexOf(':') + 1));
      const font = { mode: 'followEditor', effectiveMode: 'followEditor', fontFamily: 'Mono', fontSize: 13, lineSpacing: 20 };
      window.postMessage({ ...request, type: 'basic_settings_result', ok: true, revision: 'test', values: {
        uiFontConfig: font, codeFontConfig: font, editorFontConfig: font, ideTheme: theme, language,
        sendShortcut: 'enter', streamingEnabled: true, autoOpenFileEnabled: false, loadHistoryOnStartup: true,
        historyLoadTimeoutSeconds: 20, permissionDialogTimeoutSeconds: 300, statusBarWidgetEnabled: true,
        commitGenerationEnabled: false, sessionGitRepositoryMatchingEnabled: true, nodePath: '', minNodeVersion: 20,
        claudeConfigDir: '', claudeCliPath: '', workingDirectory: '/sample',
      } }, '*');
    }
    return true;
  };
  window.sendToJava = line => {
    if (line.startsWith('ecosystem_settings:')) {
      const { requestId, tab } = JSON.parse(line.slice(line.indexOf(':') + 1));
      const row = { id: 'one', name: 'long-entry-name-for-testing-narrow-sidebars' };
      if (tab !== 'agents') row.enabled = true;
      if (tab !== 'mcp') row.body = 'Example';
      window.postMessage({ requestId, type: 'ecosystem_settings_result', success: true,
        rows: [row], version: 'one', online: true }, '*');
    }
    if (line.startsWith('get_hooks:')) {
      const { requestId } = JSON.parse(line.slice(line.indexOf(':') + 1));
      queueMicrotask(() => window.onHookResult?.({ event: 'get_hooks', requestId, success: true, items: [], sources: [] }));
    }
    return true;
  };
}

async function checkSettingsPanels(page) {
  const main = page.locator('main');
  const panels = {
    robot: '.eco-summary', book: '.eco-summary', server: '.eco-summary',
    'symbol-event': 'input[type=search]', shield: 'textarea', ellipsis: 'input[type=checkbox]',
  };
  for (const [icon, selector] of Object.entries(panels)) {
    await page.locator('nav [role=button]:has(.codicon-' + icon + ')').click();
    const field = main.locator(selector).first();
    await field.waitFor();
    if (selector === '.eco-summary') await field.click();
    if (icon === 'ellipsis') assert.doesNotMatch(await main.innerText(), /Codex (宠物|Pet)/i);
    for (const width of [250, 320, 372, 422, 640]) {
      await page.setViewportSize({ width, height: 780 });
      const issues = await main.evaluate(element => {
        const errors = [];
        if (element.scrollWidth > element.clientWidth + 1) errors.push('horizontal overflow');
        const search = element.querySelector('input[type=search]');
        if (search && search.clientWidth < 56) errors.push('collapsed search');
        const selected = element.querySelector('button[aria-pressed=true]');
        const inactive = selected?.parentElement.querySelector('button[aria-pressed=false]');
        if (inactive && getComputedStyle(selected).backgroundColor === getComputedStyle(inactive).backgroundColor) {
          errors.push('indistinguishable provider selection');
        }
        return errors;
      });
      assert.deepEqual(issues, [], icon + ' at ' + width);
    }
    await page.setViewportSize({ width: 372, height: 780 });
  }
}

async function verify(browser, language, theme) {
  const page = await browser.newPage({ viewport: { width: 372, height: 780 } });
  page.setDefaultTimeout(5000);
  await page.route('**/*', request => {
    const url = new URL(request.request().url());
    const file = join(dist, url.pathname);
    if (url.origin !== 'https://layout.test' || !file.startsWith(dist) || !existsSync(file)) return request.abort();
    return request.fulfill({ path: file });
  });
  await page.addInitScript(installMockHost, { language, theme });
  await page.goto('https://layout.test/index.html');
  await page.locator('[data-tooltip] .codicon-settings-gear').first().click();
  await page.locator('.ccgui-basic [aria-busy="false"]').waitFor();
  await checkSettingsPanels(page);
  await page.close();
}

const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  for (const language of ['zh', 'en']) {
    for (const theme of ['dark', 'light']) await verify(browser, language, theme);
  }
  console.log('Verified six settings panels in Chinese and English, light and dark.');
} finally {
  await browser.close();
}
