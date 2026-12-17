import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

// Playwright is locked in the Webview development dependencies. This runner launches
// only the disposable VS Code instance already populated by verify-install.
const { _electron } = createRequire(new URL('../../webview/package.json',import.meta.url))('playwright-core');

async function chatFrames(page) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const panels = [];
    for (const frame of page.frames()) {
      if (await frame.locator('.input-editable').isVisible()) panels.push(frame);
    }
    if (panels.length === 2) return panels;
    await delay(100);
  }
  assert.fail('Expected both installed Webviews to render their inputs');
}

async function send(frame, text) {
  const input = frame.locator('.input-editable');
  await input.fill(text);
  await input.press('Enter');
}

async function exercise(page) {
  const [a,b] = await chatFrames(page);
  const draft = a.locator('.input-editable');
  await draft.fill('offline draft');
  await send(b,'quick');
  await b.getByText(/离线回复/).first().waitFor();
  assert.ok((await draft.innerText()).includes('offline draft'));
  await a.locator('.header-right .codicon-settings-gear').click();
  const center = a.locator('.ccgui-center');
  await center.locator('nav [aria-current="page"]').waitFor();
  assert.equal(await center.locator('nav [role=button][aria-disabled]').count(),11);
  await center.locator('nav .codicon-server').click();
  await center.locator('main').getByText(/MCP/).first().waitFor();
  await center.locator('.codicon-arrow-left').click();
  await draft.waitFor();
  assert.ok((await draft.innerText()).includes('offline draft'));
  await send(a,'hold');
  await a.getByText(/等待停止/).first().waitFor();
  await send(b,'quick 2');
  await b.getByText(/离线回复/).nth(1).waitFor();
  await a.locator('.stop-button').click();
  await a.locator('.stop-button').waitFor({ state:'hidden' });
  assert.equal(await b.getByText(/等待停止/).count(),0);
}

export async function checkUi(options) {
  const app = await _electron.launch({ ...options, timeout:60000 });
  try {
    const page = await app.firstWindow({ timeout:30000 });
    page.setDefaultTimeout(15000);
    await exercise(page);
    console.log('Verified draft, settings navigation, two independent turns and targeted stop');
  } finally {
    await app.close();
  }
}
