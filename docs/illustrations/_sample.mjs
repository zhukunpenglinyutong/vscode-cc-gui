// A synthetic command palette project. No prompts, files or metrics come from a local account.
const root = '/work/palette';
export const files = [
  'src/search.ts', 'src/SearchBox.tsx', 'test/search.test.ts', 'src/search.css', 'docs/search.md',
].map(path => ({
  path, name: path.split('/').at(-1), extension: path.split('.').at(-1),
  absolutePath: root + '/' + path, type: 'file',
}));

const phrase = (en, zh) => process.env.UI_LANG === 'zh' ? zh : en;
const title = phrase('Search commands by name', '按名称搜索命令');
export const command = 'npm test -- search';
export const testLabel = phrase('Run the search tests', '运行搜索测试');
export const prompt = phrase('Check the empty query case in ', '帮我检查空查询的处理逻辑，参考 ');
export const selection = '@' + root + '/src/search.ts#L12-24';

const text = (type, content) => ({
  type, content, raw: { uuid: type, message: { content: [{ type: 'text', text: content }] } },
});
function tool(id, name, input, content) {
  const message = (type, uuid, block) => ({
    type, content: type === 'user' ? '[tool_result]' : '', raw: { uuid, message: { content: [block] } },
  });
  return [
    message('assistant', id, { type: 'tool_use', id, name, input }),
    message('user', 'result-' + id, { type: 'tool_result', tool_use_id: id, content }),
  ];
}

const edit = (i, before, after) => tool('edit-' + i, 'Edit', {
  file_path: files[i].absolutePath, old_string: before, new_string: after,
}, 'The file has been updated');

export const chat = {
  title,
  messages: [
    text('user', phrase('Ignore case and extra spaces in command search. Add a regression test.',
      '搜索命令时忽略大小写和首尾空格，再补一个回归测试。')),
    text('assistant', phrase('I’ll check the search logic and add a test.',
      '我先看一下命令面板的筛选逻辑，再补上测试。')),
    ...tool('read', 'Read', { file_path: files[0].absolutePath }, 'return name.includes(query)'),
    ...edit(0, 'return name.includes(query)', [
      'const key = query.trim().toLowerCase()',
      'return name.toLowerCase().includes(key)',
    ].join('\n')),
    ...edit(1, 'const results = commands', [
      'const results = commands.filter(({ name }) =>',
      '  matches(name, query)',
      ')',
    ].join('\n')),
    ...edit(2, '', [
      "it('ignores case and extra spaces', () => {",
      "  expect(matches('Open File', '  OPEN ')).toBe(true)",
      '})',
    ].join('\n')),
    ...tool('test', 'Bash', { command, description: testLabel }, [
      ' PASS  test/search.test.ts', '  ✓ matches part of a command name',
      '  ✓ ignores case and extra spaces', '  ✓ lists all commands for an empty query',
      '', 'Tests:  3 passed, 3 total',
    ].join('\n')),
    text('assistant', phrase('**3 tests passed.** ` OPEN ` matches **Open File**.',
      '**3 个测试通过。** 输入 ` OPEN ` 就能找到 **Open File**。')),
  ],
};

const titles = [
  title,
  phrase('Add keyboard shortcuts to the palette', '为命令面板添加快捷键'),
  phrase('Remember recent commands', '记住最近使用的命令'),
  phrase('Fix focus when closing the menu', '修复菜单关闭后焦点丢失的问题'),
  phrase('Test navigation with arrow keys', '测试方向键导航'),
  phrase('Review color contrast in dark mode', '检查深色模式下的颜色对比度'),
  phrase('Document the shortcut API', '补充快捷键 API 文档'),
];

export function history(provider, now) {
  const codex = provider === 'codex';
  return titles.map((_, i) => {
    const id = '019e356a-6620-7c33-8600-' + String((codex ? 160 : 320) + i).padStart(12, '0');
    const time = new Date(now - [12, 48, 144, 253, 405, 3050, 4230][i] * 60_000).toISOString();
    const row = {
      title: titles[(i + (codex ? 0 : 3)) % titles.length], provider,
      messageCount: [14, 8, 25, 11, 19, 6, 15][i], ...(i === 0 && { isFavorited: true, favoritedAt: now }),
    };
    return codex ? { ...row, id, updatedAt: time } : { ...row, sessionId: id, lastTimestamp: time };
  });
}

// Same hourly rows as UsageCache.publish. The Webview worker computes all chart totals.
export function usage(today) {
  const sources = [
    ['Codex', 'gpt-5.5', 36], ['Claude', 'claude-sonnet-5', 26],
    ['OpenCode', 'deepseek-v4-pro', 17], ['DSH', 'deepseek-v4-pro', 9],
  ];
  const volume = [1, 3, 7, 14, 8, 5, 4, 8, 10, 12, 17, 8, 3, 2, 6, 12, 16, 24, 18, 11, 3, 8, 13, 9, 19, 25, 33, 15, 11, 18];
  return volume.flatMap((size, i) => {
    const hour = new Date(today - (29 - i) * 86400000).toISOString().slice(0, 10) + 'T11';
    return sources.map(([source, model, weight], j) => {
      const n = Math.round(weight * size * (1 + 0.35 * Math.sin(i * 0.7 + 3 * j)));
      return [source, hour, model, 'palette', 82 * n, 24 * n, 213 * n, 8 * n, n * 0.00065, Math.ceil(n / 152), 1];
    });
  });
}
