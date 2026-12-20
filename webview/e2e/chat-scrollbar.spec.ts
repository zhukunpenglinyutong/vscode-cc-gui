import { expect, test } from '@playwright/test';
import { APP_VERSION } from '../src/version/version';

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test('VS Code theme colors do not replace the slim transcript scrollbar', async ({ page }) => {
  await page.addInitScript(version => {
    localStorage.setItem('lastSeenChangelogVersion', version);
    window.sendToJava = () => {};
  }, APP_VERSION);
  await page.goto('/');
  await page.addStyleTag({ content: '@layer vscode-default { html { scrollbar-color: #666 #111 } } #app { zoom: 1 }' });
  const messages = page.locator('.messages-container');
  await expect(messages).toBeVisible();
  await page.evaluate(() => window.updateMessages?.(JSON.stringify([
    { type: 'assistant', id: 'a', content: 'Long answer. '.repeat(2000) },
  ])));
  await expect.poll(() => messages.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(500);
  const scrollbar = await messages.evaluate(el => ({
    colors: getComputedStyle(el).scrollbarColor,
    width: el.offsetWidth - el.clientWidth,
    inset: getComputedStyle(el, '::-webkit-scrollbar-thumb').borderLeftWidth,
  }));
  expect(scrollbar).toEqual({ colors: 'auto', width: 10, inset: '2px' });
});
