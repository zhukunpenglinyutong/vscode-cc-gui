// Run after npm run build:webview with Playwright Chromium installed.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = createRequire(new URL('../../webview/package.json', import.meta.url))('playwright');
const dist = fileURLToPath(new URL('../../webview/dist/', import.meta.url));

function installMockHost({ language, theme, provider }) {
  localStorage.setItem('language', language);
  localStorage.setItem('theme', theme);
  let state = {};
  window.__ccguiPageState = { getState: () => state, setState: next => { state = structuredClone(next); } };
  window.__ccguiBinding = 1;
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'sample';
  window.__INITIAL_TAB_PROVIDER__ = provider;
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
        sendShortcut: 'enter', streamingEnabled: true, selectionActionsEnabled: false, autoOpenFileEnabled: false, loadHistoryOnStartup: true,
        historyLoadTimeoutSeconds: 20, permissionDialogTimeoutSeconds: 300, statusBarWidgetEnabled: true,
        commitGenerationEnabled: false, sessionGitRepositoryMatchingEnabled: true, nodePath: '', minNodeVersion: 20,
        claudeConfigDir: '', claudeCliPath: '', workingDirectory: '/sample',
      } }, '*');
    }
    return true;
  };
  window.sendToJava = line => {
    if (line.startsWith('managed_sdk:')) {
      const { action, requestId } = JSON.parse(line.slice(line.indexOf(':') + 1));
      if (action === 'read' || action === 'versions') {
        window.postMessage({ type: 'managed_sdk_result', requestId, status: 'success', revision: 'test',
          version: '0.3.358', versions: ['0.3.358', '0.3.311'], source: 'remote', latestVersion: '0.3.358',
          offline: false, busy: false }, '*');
      }
    }
    if (line.startsWith('check_cli_update:')) {
      const { id, requestId } = JSON.parse(line.slice(line.indexOf(':') + 1));
      queueMicrotask(() => window.onCliUpdateCheck?.(JSON.stringify({ id, requestId, result: {
        currentVersion: '0.180.0', latestVersion: '0.180.0', updateAvailable: false, homebrew: false,
      } })));
    }
    if (line.startsWith('ecosystem_settings:')) {
      const { requestId, tab } = JSON.parse(line.slice(line.indexOf(':') + 1));
      const row = { id: 'one', name: 'long-entry-name-for-testing-narrow-sidebars' };
      if (tab !== 'agents') row.enabled = true;
      if (tab !== 'mcp') row.body = 'Example';
      window.postMessage({ requestId, type: 'ecosystem_settings_result', success: true,
        rows: tab === 'agents' ? [row] : Array.from({ length: 32 }, (_, i) =>
          ({ ...row, id: 'row-' + i, name: row.name + '-' + i })),
        version: 'one', project: { version: 'two', rows: [] }, online: true }, '*');
    }
    if (line.startsWith('get_hooks:')) {
      const { requestId } = JSON.parse(line.slice(line.indexOf(':') + 1));
      queueMicrotask(() => window.onHookResult?.({ event: 'get_hooks', requestId, success: true, items: [], sources: [] }));
    }
    if (line.startsWith('provider_settings:')) {
      const { engine, requestId } = JSON.parse(line.slice(line.indexOf(':') + 1));
      const rows = [
        { id: '__codex_cli_login__', name: 'local', active: true, native: true },
        { id: 'one', name: 'Example', active: false,
          details: { name: 'Example', auth: 'key', endpoint: 'https://example.test', model: '', remark: '' } },
      ];
      queueMicrotask(() => window.postMessage({
        type: 'provider_settings_result', engine, requestId, revision: 'test',
        status: 'success', rows: engine === 'codex' ? rows : [],
      }, '*'));
    }
    return true;
  };
}

async function checkTabs(page, selector) {
  const tabs = page.locator(selector);
  await tabs.first().waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [372, 422, 320, 280, 250, 640]) {
    await page.setViewportSize({ width, height: 780 });
    assert.equal(await tabs.count(), 3);
    const issues = await tabs.evaluateAll(buttons => buttons.flatMap(button => {
      const label = document.createRange();
      label.selectNodeContents(button.lastChild);
      const lines = new Set(Array.from(label.getClientRects(), rect => rect.top));
      return getComputedStyle(button).flexDirection !== 'row' || lines.size !== 1
        || button.scrollWidth > button.clientWidth + 1 ? [button.innerText] : [];
    }));
    assert.deepEqual(issues, [], 'Wrapped or clipped tabs at ' + width);
    const overflow = await tabs.first().evaluate(button => {
      const bar = button.parentElement;
      const main = button.closest('main');
      return {
        tabs: bar.scrollWidth - bar.clientWidth,
        vertical: bar.scrollHeight - bar.clientHeight,
        page: main.scrollWidth - main.clientWidth,
      };
    });
    assert.equal(overflow.vertical, 0, 'Unexpected vertical scrollbar in ' + selector + ' at ' + width);
    assert.ok(overflow.page <= 1 && overflow.tabs <= 1, JSON.stringify({ width, overflow }));
  }
}

async function checkBodyScroll(page, marker) {
  const main = page.locator('.ccgui-center main');
  const tabs = main.locator('.ccgui-settings-tabs');
  const bar = await tabs.isVisible() ? await tabs.boundingBox() : null;
  await main.hover();
  const top = await page.locator(marker).evaluate(el => el.getBoundingClientRect().top);
  await page.mouse.wheel(0, 180);
  await page.waitForFunction(({ marker, top }) =>
    document.querySelector(marker).getBoundingClientRect().top < top, { marker, top });
  if (bar) assert.deepEqual(await tabs.boundingBox(), bar, 'Tabs must stay in place when scrolling');
  assert.equal(await main.evaluate(el => el.scrollHeight - el.clientHeight), 0,
    'Only the content below the tabs should scroll');
  await page.mouse.wheel(0, -180);
  await page.waitForFunction(({ marker, top }) =>
    document.querySelector(marker).getBoundingClientRect().top === top, { marker, top });
}

async function checkSettingsPanels(page) {
  const main = page.locator('main');
  const panels = {
    agents: '.eco-summary', skills: 'article.skill-card', mcp: 'article.server-card',
    hooks: 'input[type=search]', permissions: 'textarea', other: 'input[type=checkbox]',
  };
  for (const [icon, selector] of Object.entries(panels)) {
    await page.locator('nav [data-settings-tab="' + icon + '"]').click();
    const field = main.locator(selector).first();
    await field.waitFor();
    if (selector === '.eco-summary') await field.click();
    if (icon === 'skills' || icon === 'mcp') {
      assert.equal(await main.getAttribute('data-panel'), icon);
      assert.equal(await main.locator('.eco-card, [data-preview]').count(), 0);
      await main.locator('footer').waitFor();
      await field.locator('button[aria-expanded=false]:not([aria-haspopup])').click();
      const id = icon === 'skills' ? 'skill' : 'mcp';
      await field.locator('[data-preview="' + id + '"]').click();
      const preview = page.locator('dialog[open][data-sample="' + id + '"]');
      await preview.waitFor();
      await preview.press('Escape');
      await preview.waitFor({ state: 'detached' });
      const toolbar = main.getByRole('searchbox');
      const position = await toolbar.boundingBox();
      const summary = await main.locator('footer').boundingBox();
      await checkBodyScroll(page, selector + '[data-expanded=true]');
      assert.deepEqual(await toolbar.boundingBox(), position, 'Search must stay visible');
      assert.deepEqual(await main.locator('footer').boundingBox(), summary, 'Counts must stay visible');
    }
    if (icon === 'other') assert.doesNotMatch(await main.innerText(), /Codex (宠物|Pet)/i);
    for (const width of [250, 320, 372, 422, 640]) {
      await page.setViewportSize({ width, height: 780 });
      const issues = await main.evaluate(element => {
        const errors = [];
        if (element.scrollWidth > element.clientWidth + 1) errors.push('horizontal overflow');
        const search = element.querySelector('input[type=search]');
        if (search && search.clientWidth < 56) errors.push('collapsed search');
        const entry = element.querySelector('article[data-expanded]');
        if (entry) {
          const name = entry.querySelector('button[aria-expanded=true]').getBoundingClientRect();
          const toggle = entry.querySelector('[role=switch]').getBoundingClientRect();
          if (toggle.left < name.right - 1 || toggle.right > element.getBoundingClientRect().right + 1) {
            errors.push('switch must fit to the right of the name');
          }
        }
        const selected = element.querySelector('button[aria-pressed=true]');
        const inactive = selected?.parentElement.querySelector('button[aria-pressed=false]');
        if (inactive && getComputedStyle(selected).backgroundColor === getComputedStyle(inactive).backgroundColor
            && !(getComputedStyle(selected).color !== getComputedStyle(inactive).color
              && getComputedStyle(selected, '::after').height === '2px')) {
          errors.push('indistinguishable provider selection');
        }
        return errors;
      });
      assert.deepEqual(issues, [], icon + ' at ' + width);
    }
    await page.setViewportSize({ width: 372, height: 780 });
  }
}

async function openBasicSettings(page) {
  await page.goto('https://layout.test/index.html');
  await page.locator('[data-tooltip] .codicon-settings-gear').first().click();
  await page.locator('.ccgui-basic [aria-busy="false"]').waitFor();
}

async function checkLargeText(page) {
  await page.evaluate(() => localStorage.setItem('fontSizeLevel', '6'));
  await page.setViewportSize({ width: 250, height: 600 });
  await openBasicSettings(page);
  await page.locator('[data-basic-tab=behavior]').click();
  const body = page.locator('.ccgui-basic .ccgui-settings-tabs + div');
  assert.equal(await body.evaluate(el => el.scrollWidth - el.clientWidth), 0, 'Unexpected horizontal scrollbar');
  for (const id of ['shortcut', 'permission', 'history']) {
    const row = body.locator('[data-setting="' + id + '"]');
    assert.ok(await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1
      && el.querySelector('[data-preview]').clientWidth >= el.clientWidth / 2), 'Collapsed setting at 250px: ' + id);
  }
  await checkBodyScroll(page, '[data-setting=shortcut]');
}

async function checkSdkLayout(browser, language, theme) {
  const page = await openSettingsPage(browser, language, theme, 'codex');
  await page.locator('nav [data-settings-tab="dependencies"]').click();
  const main = page.locator('main[data-panel=dependencies]');
  await main.getByText('v0.3.358', { exact: true }).first().waitFor();
  const check = main.getByRole('button', { name: language === 'zh' ? '检查更新' : 'Check for updates' });
  await check.click();
  await main.getByRole('status').filter({ hasText: '0.180.0' }).waitFor();
  for (const width of [387, 250, 320, 480, 640]) {
    await page.setViewportSize({ width, height: 680 });
    const issues = await main.evaluate(panel => {
      const errors = [];
      const title = [...panel.querySelectorAll('h3')].find(h => h.textContent === 'Codex CLI');
      const refresh = panel.querySelector('.codicon-refresh');
      const preview = panel.querySelector('[data-preview=updates]');
      const label = preview.querySelector('span').getBoundingClientRect();
      const hint = preview.querySelector('small').getBoundingClientRect();
      const name = document.createRange();
      name.selectNodeContents(title.lastChild);
      if (new Set(Array.from(name.getClientRects(), rect => rect.top)).size !== 1) errors.push('CLI name wraps');
      const result = panel.querySelector('[role=status]').getBoundingClientRect();
      if (result.top < title.getBoundingClientRect().bottom) errors.push('CLI status must follow the heading');
      if (!refresh?.getBoundingClientRect().width) errors.push('SDK refresh icon hidden');
      if (Math.abs(label.left - hint.left) > 1 || Math.abs(label.left - preview.getBoundingClientRect().left) > 1) {
        errors.push('Update label and hint must align at the left edge');
      }
      if (panel.scrollWidth > panel.clientWidth + 1) errors.push('Horizontal overflow');
      return errors;
    });
    assert.deepEqual(issues, [], 'SDK layout at ' + width);
  }
  const auto = main.getByRole('checkbox');
  const enabled = await auto.isChecked();
  await main.locator('[data-preview=updates]').click();
  const preview = page.locator('dialog[open][data-sample=updates]');
  await preview.press('Escape');
  await preview.waitFor({ state: 'detached' });
  assert.equal(await auto.isChecked(), enabled);
  await main.locator('details > summary').click();
  await main.getByText(/npm install -g @openai\/codex/).waitFor();
  await main.getByRole('button', { name: /已移至|Moved to/ }).click();
  await page.locator('.ccgui-provider-settings #panel-cli').waitFor();
  await page.close();
}

async function openSettingsPage(browser, language, theme, provider) {
  const page = await browser.newPage({ viewport: { width: 372, height: 780 } });
  page.setDefaultTimeout(5000);
  await page.route('**/*', request => {
    const url = new URL(request.request().url());
    const file = join(dist, url.pathname);
    if (url.origin !== 'https://layout.test' || !file.startsWith(dist) || !existsSync(file)) return request.abort();
    return request.fulfill({ path: file });
  });
  await page.addInitScript(installMockHost, { language, theme, provider });
  await openBasicSettings(page);
  return page;
}

async function checkSearchDrafts(page) {
  for (const tab of ['skills', 'mcp', 'agents']) {
    await page.locator('nav [data-settings-tab="' + tab + '"]').click();
    const card = page.locator('main .skill-card, main .server-card, main .eco-card').first();
    await card.locator('button[aria-expanded=false]:not([aria-haspopup])').click();
    await card.getByRole('button', { name: 'Edit', exact: true }).click();
    const draft = page.locator('main textarea');
    await draft.fill('unsaved ' + tab);
    await draft.press('Control+k');
    const search = page.locator('.ccgui-center input[type=search]').first();
    await search.fill('Ctrl Enter');
    await page.locator('[data-setting="shortcut"]').waitFor();
    await search.press('Escape');
    await page.locator('main[data-panel="' + tab + '"]').waitFor();
    assert.equal(await draft.inputValue(), 'unsaved ' + tab);
  }
}

async function verify(browser, language, theme) {
  const page = await openSettingsPage(browser, language, theme, 'claude');
  await checkTabs(page, '.ccgui-basic .ccgui-settings-tabs > button');
  await page.setViewportSize({ width: 372, height: 360 });
  for (const tab of ['behavior', 'appearance', 'environment']) {
    await page.locator('[data-basic-tab="' + tab + '"]').click();
    await checkBodyScroll(page, '.ccgui-basic .ccgui-settings-tabs + div > :first-child');
  }
  await page.keyboard.press('Control+k');
  const search = page.locator('.ccgui-center input[type=search]').first();
  await search.fill('a');
  await checkBodyScroll(page, '.ccgui-basic [role=status]');
  await page.setViewportSize({ width: 640, height: 780 });
  await search.fill('Ctrl Enter');
  const shortcut = page.locator('[data-setting="shortcut"]');
  const selected = await shortcut.locator('[aria-pressed=true]').innerText();
  await shortcut.locator('[data-preview="shortcut"]').click();
  await page.locator('dialog[open]').waitFor();
  await page.keyboard.press('Escape');
  assert.equal(await shortcut.locator('[aria-pressed=true]').innerText(), selected);
  await search.press('Escape');
  await checkSettingsPanels(page);
  if (language === 'en' && theme === 'light') await checkSearchDrafts(page);
  await page.locator('nav [data-settings-tab="providers"]').click();
  await page.getByRole('tab', { name: 'Codex' }).click();
  await page.getByText('Example', { exact: true }).waitFor();
  await checkTabs(page, '.ccgui-provider-settings [role=tab]');
  await page.setViewportSize({ width: 372, height: 780 });
  if (language === 'zh') {
    const toolbar = page.locator('.ccgui-provider-toolbar');
    const title = await toolbar.getByRole('heading').boundingBox();
    const add = await toolbar.getByRole('button', { name: '添加' }).boundingBox();
    assert.ok(title && add && title.y < add.y + add.height && add.y < title.y + title.height,
      'The Chinese toolbar should fit on one row at 372px');
  }
  await page.getByRole('tab', { name: 'Claude Code' }).click();
  await page.locator('.ccgui-models-row').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: language === 'zh' ? '添加模型' : 'Add Model' }).click();
  const id = await dialog.locator('#model-id-input').boundingBox();
  const label = await dialog.locator('#model-label-input').boundingBox();
  assert.ok(id && label && label.y >= id.y + id.height, 'Use the whole narrow dialog for each model field');
  await dialog.locator('#model-id-input').fill('custom-example');
  await dialog.getByRole('form').getByRole('button', { name: language === 'zh' ? '添加' : 'Add' }).click();
  await dialog.getByText('custom-example', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('button:has(.codicon-arrow-left)').first().click();
  await page.getByTestId('model-config-trigger').click();
  await page.getByTestId('model-selector-dropdown').getByText('custom-example', { exact: true }).waitFor();
  await checkLargeText(page);
  await page.close();
}

const browser = await chromium.launch({ executablePath: process.env.CHROME, ignoreDefaultArgs: ['--hide-scrollbars'] });
try {
  for (const language of ['zh', 'en']) {
    for (const theme of ['dark', 'light']) {
      await checkSdkLayout(browser, language, theme);
      await verify(browser, language, theme);
    }
  }
  console.log('Verified settings scrolling, tab bars, SDK and CLI updates, six other settings panels and the custom model picker in Chinese and English, light and dark.');
} finally {
  await browser.close();
}
