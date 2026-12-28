import { expect, test } from '@playwright/test';
import { APP_VERSION } from '../src/version/version';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(version => {
    localStorage.setItem('lastSeenChangelogVersion', version);
    localStorage.setItem('language', 'zh-CN');
    window.__ccguiPageState = { getState: () => ({}), setState: () => {} };
    window.__ccguiCliModes = {
      grok: ['default'], kimi: ['default'], opencode: ['default'], pi: ['default'], omp: ['default'],
      dsh: ['default'], gemini: ['default'], minimax: ['default'], zcode: ['default'],
    };
    window.__ccguiRequest = async () => true;
    window.__INITIAL_TAB_PROVIDER__ = 'claude';
    window.__CCGUI_PAGE_CONTEXT_READY__ = true;
    window.sendToJava = message => {
      if (message.startsWith('create_new_session:')) sessionStorage.setItem('transition', message);
      return true;
    };
  }, APP_VERSION);
  await page.goto('/');
  await expect(page.locator('.messages-container')).toBeVisible();
});

test('the welcome picker stays below the logo and all host providers are reachable', async ({ page }) => {
  const messages = page.locator('.messages-container');
  const logo = messages.locator('[role="button"][aria-expanded]');
  const menu = messages.locator('.provider-dropdown');
  const rows = menu.locator('[data-provider-id]');
  await logo.click();
  await expect(rows).toHaveCount(11);
  await expect(menu.locator('.selected')).toHaveAttribute('data-provider-id', 'claude');
  await expect(menu).toBeInViewport({ ratio: 1 });
  const rect = await logo.boundingBox();
  const box = await menu.boundingBox();
  if (!rect || !box) throw new Error('Missing welcome picker');
  expect(box.y).toBeGreaterThan(rect.y + rect.height);
  expect(Math.abs(box.x + box.width / 2 - rect.x - rect.width / 2)).toBeLessThan(2);
  await rows.last().click();
  await expect(menu).toHaveCount(0);
  expect(await page.evaluate(() => sessionStorage.getItem('transition'))).toContain('"provider":"zcode"');
  expect(await messages.evaluate(el => el.scrollTop)).toBe(0);
});

test('Codex quick modes and /approvals open distinct menus', async ({ page }) => {
  await page.evaluate(() => {
    window.onCodexInteractionResponse?.(JSON.stringify({
      requestType: 'codex_mode_snapshot',
      selection: { permissionMode: 'bypassPermissions', collaborationMode: 'default',
        approvalPreset: 'full-access', sandboxSource: 'user', sandboxSelection: 'danger-full-access' },
    }));
    window.applyBackendTabState?.(JSON.stringify({
      provider: 'codex', permissionMode: 'bypassPermissions', model: 'gpt-6.3-astra', reasoningEffort: 'high',
    }));
  });
  const trigger = page.locator('.button-area .mode-full-auto-active');
  const menu = page.locator('.selector-dropdown');
  await expect(trigger).toBeVisible();
  await trigger.click();
  await expect(menu.locator('.selector-option')).toHaveCount(5);
  await expect(menu.getByTestId('mode-option-bypassPermissions').locator('.check-mark')).toBeVisible();
  await expect(menu.locator('select')).toHaveCount(0);
  await expect(menu).toBeInViewport({ ratio: 1 });
  await trigger.click();
  const editor = page.locator('.input-editable');
  await editor.fill('/approvals');
  await editor.press('Enter');
  await expect(menu.locator('select')).toHaveCount(3);
  await expect(menu.locator('select').last()).toHaveValue('danger-full-access');
  await expect(menu.locator('.selector-option')).toHaveCount(0);
  await expect(menu.getByRole('status')).toBeVisible();
});
