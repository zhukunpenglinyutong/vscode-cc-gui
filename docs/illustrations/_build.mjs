// CSS pixels in a 600 × 900 Webview at 110%. Render the generated pages with readme-illustrations.
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('Provide the temporary folder containing base.css and shots/');
copyFileSync(new URL('../../media/icon.png', import.meta.url), join(dir, 'icon.png'));
copyFileSync(new URL('./cards.css', import.meta.url), join(dir, 'cards.css'));

const cards = [
  {
    id: '01-hero', tint: 'blue',
    zh: ['CC GUI <b>for VS Code</b>', '11 款编程 CLI<br>一个对话面板',
      '在侧栏用 Claude Code 改代码，<br>另开页签让 Codex 检查测试。<br>每个会话都能单独选工具。'],
    en: ['CC GUI <b>for VS Code</b>', '11 coding CLIs.<br>One chat panel.',
      'Edit with Claude Code in the sidebar and review tests with Codex in a new tab. Choose a tool for each chat.'],
    layers: zh => [
      crop('chat', [0, 0, 600, zh ? 520 : 544], [488, zh ? 36 : 26], 0.83),
      crop('chat', [9, 708, 583, 184], [534, 482], 0.92, 9),
      crop('tools', [54, zh ? 444 : 445, 220, zh ? 405 : 404], [936, 184], 1, 7),
    ],
  },
  {
    id: '02-context', tint: 'violet',
    zh: ['编辑器选区', '选中哪几行，<br>就问哪几行',
      '选区自带文件名和行号，还能用 @ 引用<br>测试文件。评审 Markdown 时，原文<br>和批注会一起出现在草稿里。'],
    en: ['Editor context', 'Ask about the<br>lines you select',
      'Send a line range to chat and use @ to add a test file. For Markdown, attach a comment alongside the passage it refers to.'],
    layers: () => [
      crop('reference', [9, 708, 583, 184], [485, 62], 1, 10),
      crop('review', [12, 512, 577, 233], [563, 285], 1.03, 12),
    ],
  },
  {
    id: '03-approval', tint: 'peach',
    zh: ['Claude Code · 权限', '先看命令，<br>再决定是否运行',
      '先核对命令和工作目录。<br>只想跑这次测试，就选「允许一次」。'],
    en: ['Claude Code · Permissions', 'Check the command<br>before it runs',
      'Review the command and its working directory in chat. Choose Allow Once to run just this test command.'],
    layers: zh => [
      crop('modes', zh ? [87, 586, 339, 263] : [82, 606, 510, 243], [504, zh ? 29 : 40], 0.94, 7),
      crop('approval', zh ? [1, 566, 599, 334] : [1, 568, 599, 332], [602, 288], 0.86, 14),
    ],
  },
  {
    id: '04-edits', tint: 'green',
    zh: ['Codex · 文件改动', '测试通过了，<br>再看看改了什么',
      '展开命令看测试结果，在「编辑」面板<br>逐个查看文件差异。只有能核验的<br>Codex 改动才支持撤销。'],
    en: ['Codex · Edits', 'Tests passed.<br>What changed?',
      'Expand the test output, then open each diff from the Edits panel. Undo is available for verified Codex changes.'],
    layers: zh => [
      crop('tests', [10, 265, 580, 322], [486, 40], 1, 14),
      crop('edits', zh ? [23, 479, 555, 164] : [23, 484, 555, 162], [578, 385], 1.04, 9),
    ],
  },
  {
    id: '05-history', tint: 'sky',
    zh: ['历史会话', '找到上次的会话，<br>接着聊',
      'Claude Code 和 Codex 各有历史列表。<br>按标题或会话 ID 搜索，<br>也可以只看收藏的会话。'],
    en: ['History', 'Pick up where<br>you left off',
      'Search by title or session ID and star chats you revisit. Claude Code and Codex each have their own history.'],
    layers: () => [
      crop('history', [1, 0, 599, 262], [475, 70], 0.9, 15, -4),
      crop('threads', [1, 0, 599, 334], [623, 275], 0.9, 15),
    ],
  },
  {
    id: '06-usage', tint: 'blue',
    zh: ['本地用量统计 · 示例', '哪个工具用的<br>Token 最多？',
      '按来源看占比，按日期比较用量。<br>费用按本地日志和可用单价估算，<br>实际金额以账单为准。'],
    en: ['Local usage · Example', 'Where did your<br>tokens go?',
      'Compare tools and spot daily spikes. Cost estimates use local logs and available prices. Check your bill for actual charges.'],
    layers: () => [
      crop('usage', [80, 107, 507, 501], [519, 28], 0.9, 16),
      crop('usage', [96, 636, 474, 72], [606, 494], 1.15, 10),
    ],
  },
];

function crop(shot, [x, y, w, h], [left, top], scale, radius = 16, angle = 0) {
  return { shot, style: [
    '--shot:var(--' + shot + ')', '--x:' + x + 'px', '--y:' + y + 'px', '--w:' + w + 'px', '--h:' + h + 'px',
    '--k:' + scale, 'left:' + left + 'px', 'top:' + top + 'px', 'border-radius:' + radius + 'px',
    'transform:rotate(' + angle + 'deg)',
  ].join(';') };
}

function html(card, lang) {
  const [tag, title, body] = card[lang];
  const layers = card.layers(lang === 'zh');
  const shots = [...new Set(layers.map(layer => layer.shot))];
  const variables = theme => shots.map(shot => `--${shot}:url(shots/${lang}/${shot}-${theme}.png)`).join(';');
  const hero = card === cards[0];
  return `<!doctype html>
<html lang="${lang === 'zh' ? 'zh-CN' : 'en'}">
<meta charset="utf-8">
<link rel="stylesheet" href="base.css">
<link rel="stylesheet" href="cards.css">
<style>
  :root { ${variables('light')} }
  @media (prefers-color-scheme: dark) { :root { ${variables('dark')} } }
</style>
<div id="canvas" data-tint="${card.tint}" class="${hero ? 'tall' : ''}">
  <div class="dots"></div>
  <div class="copy">
    <div class="label">${hero ? '<img src="icon.png" width="42" height="42" alt="">' : ''}${tag}</div>
    <h2 class="headline">${title}</h2>
    <p class="lede">${body}</p>
  </div>
  ${layers.map(layer => `<div class="crop" style="${layer.style}"></div>`).join('\n  ')}
</div>
</html>`;
}

for (const card of cards) {
  for (const lang of ['en', 'zh']) {
    writeFileSync(join(dir, card.id + '-' + lang + '.html'), html(card, lang));
  }
}
