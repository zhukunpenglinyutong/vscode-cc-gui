// Feed the production VS Code Webview public examples at the host callback boundary.
import { previewCliModes } from '../../src/cli/cliTools.ts';
import { chat, command, files, history, prompt, selection, testLabel, usage } from './_sample.mjs';

const language = process.env.UI_LANG === 'zh' ? 'zh' : 'en';
export const locale = language === 'zh' ? 'zh-CN' : 'en-US';
export const viewport = { width: 600, height: 900 };
export const url = 'http://127.0.0.1:48639/';
const now = new Date(2026, 11, 10, 16, 30).valueOf();

function install({ language, provider, cliModes, sessions, files, rows }) {
  localStorage.setItem('language', language);
  localStorage.setItem('lastSeenChangelogVersion', '99.0.0');
  localStorage.setItem('openSourceBannerDismissed', 'true');
  window.__pendingLanguageConfig = { language, source: 'user' };
  window.__INITIAL_IDE_THEME__ = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  window.__INITIAL_TAB_PROVIDER__ = provider;
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'palette';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  window.__ccguiDisplay = { fontSizeLevel: 4 };
  window.__ccguiCliModes = cliModes;
  window.__ccguiBinding = 1;
  let state;
  window.__ccguiPageState = { getState: () => state, setState: value => { state = value; } };

  function reply(line) {
    const [event] = line.split(':');
    const payload = () => JSON.parse(line.slice(event.length + 1));
    if (event === 'get_dependency_status') {
      const installed = { status: 'installed', meetsMinimumVersion: true };
      window.updateDependencyStatus?.(JSON.stringify({ 'claude-sdk': installed, 'codex-sdk': installed }));
    }
    if (event === 'list_files') window.onFileListResult(JSON.stringify({ requestId: payload().requestId, files }));
    if (event === 'load_history_data') {
      window.setHistoryData({ success: true, provider, sessions, total: sessions.reduce((sum, row) => sum + row.messageCount, 0) });
    }
    if (event === 'codex_native_list_threads') {
      window.onCodexNativeData(JSON.stringify({
        requestType: event, requestId: payload().requestId, source: 'native',
        data: sessions, total: sessions.length, nextCursor: null,
      }));
    }
    if (event === 'usage_sync') {
      const { id } = payload();
      window.onUsageStatistics(id, { phase: 'batch', batch: rows });
      window.onUsageStatistics(id, { phase: 'done', updated: Date.now() });
    }
  }
  window.sendToJava = line => {
    setTimeout(() => reply(line), 0);
    return true;
  };
  window.__ccguiRequest = async line => window.sendToJava(line);
}

async function openPanel(page, provider) {
  page.setDefaultTimeout(15000);
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(install, {
    language, provider, cliModes: previewCliModes(), files, sessions: history(provider, now),
    rows: usage(Date.UTC(2026, 11, 10)),
  });
  await page.reload();
  await page.locator('.input-editable').waitFor();
}

async function conversation(page) {
  await page.evaluate(({ title, messages }) => {
    window.setSessionId('019e356a-6620-7c33-8600-000000000160');
    window.updateMessages(JSON.stringify(messages));
    window.updateSessionTitle('019e356a-6620-7c33-8600-000000000160', title);
  }, chat);
  await page.locator('.message.user').first().waitFor();
  await page.getByText(testLabel, { exact: true }).waitFor();
}

async function reference(page) {
  await page.locator('.input-editable').click();
  await page.evaluate(ref => window.insertCodeSnippetAtCursor(ref), selection);
  await page.locator('.input-editable .file-tag').waitFor();
  await page.keyboard.insertText(' ' + prompt);
  await page.keyboard.type('@search', { delay: 65 });
  await page.getByText('search.test.ts', { exact: true }).first().click();
  await page.locator('.input-editable .file-tag').nth(1).waitFor();
}

async function approval(page) {
  await page.evaluate(request => window.showPermissionDialog(JSON.stringify(request)), {
    channelId: 'search', dialogToken: 'search-approval', toolName: 'Bash', provider: 'claude',
    inputs: { cwd: 'palette', command, description: testLabel },
  });
  await page.locator('.permission-dialog-v3').waitFor();
}

async function tests(page) {
  await conversation(page);
  await page.getByText(testLabel, { exact: true }).click();
  await page.getByText(/3 passed, 3 total/).waitFor();
}

async function edits(page) {
  await conversation(page);
  await page.locator('.status-panel-tab:has(.codicon-edit)').click();
  await page.locator('.status-panel-popover .file-change-item').nth(2).waitFor();
}

async function historyList(page) {
  await page.locator('.header .codicon-history').first().click();
  await page.locator('.history-search-input').waitFor();
  await page.getByText(chat.title, { exact: true }).first().waitFor();
}

async function dashboard(page) {
  const zh = language === 'zh';
  await page.getByRole('button', { name: zh ? '设置' : 'Settings', exact: true }).click();
  await page.getByRole('button', { name: zh ? '使用统计' : 'Usage Statistics', exact: true }).click();
  await page.locator('.usageRoot .numbers').waitFor();
  await page.locator('.usageRoot .legend').getByText('Codex').waitFor();
}

async function menu(page, index) {
  await page.locator('.button-area-left .selector-button').nth(index).click();
  await page.locator('.selector-dropdown').first().waitFor();
}

export const shots = [
  ['chat', 'claude', expandedChat],
  ['review', 'claude', review],
  ['tools', 'claude', page => menu(page, 1)],
  ['modes', 'claude', page => menu(page, 2)],
  ['approval', 'claude', approval],
  ['tests', 'codex', tests],
  ['edits', 'codex', edits],
  ['reference', 'claude', reference],
  ['history', 'claude', historyList],
  ['threads', 'codex', historyList],
  ['usage', 'claude', dashboard],
].map(([name, provider, prepare]) => ({
  name,
  async prepare(page) {
    await openPanel(page, provider);
    await prepare(page);
  },
}));

async function expandedChat(page) {
  await conversation(page);
  await page.getByText(/编辑文件|Batch Edit Files/).first().click();
  await page.locator('.input-editable').click();
  await page.keyboard.insertText(language === 'zh' ? '空查询时会显示哪些命令？' : 'What happens with an empty query?');
}

async function review(page) {
  const zh = language === 'zh';
  await page.evaluate(({ quote, comment }) => {
    const target = { targetId: 'palette', targetEpoch: '1' };
    window.setArtifactReviewTarget(JSON.stringify(target));
    window.addArtifactReview(JSON.stringify({
      ...target, id: 'guide', path: 'docs/search.md', documentHash: 'palette',
      annotations: [{
        id: 'match', revision: 1, startLine: 8, endLine: 9, status: 'attached',
        precision: 'exact', selectedText: quote, sourceText: quote, comment,
      }],
    }));
  }, {
    quote: zh ? '输入关键词即可筛选命令。' : 'Type a keyword to filter commands.',
    comment: zh ? '请补一个忽略大小写的例子。' : 'Add an example showing case-insensitive search.',
  });
  await page.locator('.artifact-review-drafts summary').click();
}
