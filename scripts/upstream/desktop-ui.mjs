import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

export async function chatFrames(page) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const panels = [];
    for (const frame of page.frames()) {
      try {
        // Inputs can render before the host reports dependency status.
        if (await frame.locator('.input-editable').isVisible()
          && await frame.evaluate(() => window.__dependencyStatusState === 'ready')) panels.push(frame);
      } catch (error) {
        // VS Code replaces temporary frames during startup. Only retry discovery.
        if (!frame.isDetached()) throw error;
      }
    }
    if (panels.length === 2 && panels.every(frame => !frame.isDetached())) return panels;
    await delay(100);
  }
  assert.fail('Expected both installed Webviews to render inputs and report ready');
}

async function send(frame, text) {
  const input = frame.locator('.input-editable');
  await input.fill(text);
  await frame.locator('.submit-button:enabled:not(.stop-button)').waitFor();
  await input.press('Enter');
}

async function exercise(page) {
  const [a,b] = await chatFrames(page);
  const secondary = await page.locator('[id="workbench.parts.auxiliarybar"]').boundingBox();
  const inputs = await Promise.all([a,b].map(frame => frame.locator('.input-editable').boundingBox()));
  assert.ok(secondary && inputs.some(box => box && box.x >= secondary.x
    && box.x + box.width <= secondary.x + secondary.width), 'Expected a chat input in the Secondary Side Bar');
  // Exercise VS Code resource URLs and CSP using the actual installed bundles.
  await a.locator('.version-tag').click();
  const dialog = a.locator('.changelog-dialog');
  await dialog.locator('.changelog-content').first().waitFor();
  const version = await dialog.locator('.changelog-version-badge').innerText();
  await dialog.locator('.changelog-footer .changelog-nav-btn').last().click();
  await dialog.locator('.changelog-content').first().waitFor();
  assert.notEqual(await dialog.locator('.changelog-version-badge').innerText(), version);
  await dialog.locator('.changelog-close-btn').click();
  const draft = a.locator('.input-editable');
  await draft.fill('offline draft');
  await send(b,'quick');
  await b.getByText(/离线回复/).first().waitFor();
  assert.ok((await draft.innerText()).includes('offline draft'));
  await a.locator('.header-right .codicon-settings-gear').click();
  const center = a.locator('.ccgui-center');
  await center.locator('nav [aria-current="page"]').waitFor();
  assert.equal(await center.locator('nav [role=button][aria-disabled]').count(),11);
  await a.locator('body').press('Control+k');
  const search = center.locator('input[type=search]').first();
  await search.fill('Ctrl Enter');
  await center.locator('[data-preview="shortcut"]').click();
  const preview = a.locator('dialog[open][data-sample="shortcut"]');
  await preview.waitFor();
  await preview.press('Escape');
  await preview.waitFor({ state: 'detached' });
  await search.press('Escape');
  for (const tab of ['skills', 'mcp']) {
    await center.locator('nav [data-settings-tab="' + tab + '"]').click();
    const panel = center.locator('main[data-panel="' + tab + '"] .' + tab + '-settings-section');
    await panel.getByRole('heading', { name: tab === 'mcp' ? /MCP/ : /Skills|技能/i }).first().waitFor();
    await panel.getByRole('searchbox').waitFor();
    const id = tab === 'skills' ? 'skill' : 'mcp';
    const name = tab === 'skills' ? 'sample-skill' : 'sample-server';
    const row = panel.locator('article[data-expanded]').filter({ hasText: name });
    const toggle = row.getByRole('switch', { name });
    await toggle.waitFor();
    assert.equal(await panel.locator('.eco-card, [data-preview]').count(), 0);
    await row.getByText(name, { exact: true }).click();
    await row.locator('[data-preview="' + id + '"]').click();
    const sample = a.locator('dialog[open][data-sample="' + id + '"]');
    await sample.waitFor();
    await sample.press('Escape');
    await sample.waitFor({ state: 'detached' });
    assert.equal(await toggle.getAttribute('aria-checked'), String(tab === 'skills'));
  }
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
  // Playwright is locked in the Webview development dependencies.
  const { _electron } = createRequire(new URL('../../webview/package.json',import.meta.url))('playwright-core');
  const app = await _electron.launch({ ...options, timeout:60000 });
  try {
    const page = await app.firstWindow({ timeout:30000 });
    page.setDefaultTimeout(15000);
    await exercise(page);
    console.log('Verified draft, settings navigation, Skills and MCP previews, two independent turns and targeted stop');
  } finally {
    await app.close();
  }
}
