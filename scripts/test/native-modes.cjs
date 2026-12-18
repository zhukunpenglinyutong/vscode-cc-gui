// Only the disposable profile's known fixture file is eligible. A stale approval
// must not overwrite a manual edit made while the dialog was open.
const { randomUUID } = require('node:crypto');
const { lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { basename, dirname, join } = require('node:path');

function loadFixture(cwd) {
  if (!basename(dirname(cwd)).startsWith('ccgui-repair-') || cwd !== join(process.env.HOME, '../P')) return;
  const file = join(cwd, 'one.js');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file || stat.size > 1024) return;
  const text = readFileSync(file, 'utf8');
  if (!/^const owner = '(?:user|mine)';\nconst value = [12];\n$/.test(text)) return;
  return { text, file, version: [stat.ino, stat.mtimeMs, stat.ctimeMs].join('/') };
}

function apply(cwd, prior) {
  const tmp = join(cwd, '.demo-' + randomUUID());
  try {
    writeFileSync(tmp, prior.text.replace('value = ' + prior.before, 'value = ' + prior.after), { flag: 'wx', mode: 0o600 });
    const current = loadFixture(cwd);
    if (current?.version !== prior.version || current.text !== prior.text) return false;
    renameSync(tmp, prior.file);
    return true;
  } finally {
    rmSync(tmp, { force: true });
  }
}

module.exports = function modes(cwd, send, notify, complete) {
  let plan, pending;
  return {
    reply(frame) {
      if (!pending || frame.id !== pending.rpc) return false;
      const approved = ['accept', 'acceptForSession'].includes(frame.result?.decision);
      const request = pending;
      pending = undefined;
      const applied = approved && apply(cwd, request);
      notify('item/completed', { item: { ...request.item, status: applied ? 'completed' : 'declined' } });
      complete(applied ? '已修改 one.js' : '已拒绝或文件已变化');
      return true;
    },
    cancel() { pending = undefined; },
    plan() { return plan; },
    start(method, params, text, threadId, turnId) {
      const paused = plan?.pauseNext && (method !== 'turn/start' || text.startsWith('Implement the following plan:'));
      plan = undefined;
      if (paused) {
        notify('item/agentMessage/delta', { itemId: randomUUID(), delta: '等待手动停止' });
      } else if (method === 'thread/compact/start') {
        const item = { type: 'contextCompaction', id: randomUUID(), status: 'completed', summary: '离线压缩摘要' };
        notify('item/completed', { item });
        complete('已压缩');
      } else if (method === 'review/start') {
        complete('离线审查完成');
      } else if (text.startsWith('Implement the following plan:')) {
        complete('离线计划执行完成');
      } else if (params.collaborationMode?.mode === 'plan' && /demo-plan/.test(text)) {
        const item = { id: randomUUID(), type: 'plan', text: '检查 one.js 的示例值。' };
        plan = { id: turnId, status: 'completed', items: [item], pauseNext: text.includes('demo-plan-hold-control') };
        notify('item/completed', { item });
        complete('离线计划已生成');
      } else if (/demo-edit/.test(text)) {
        const entry = loadFixture(cwd);
        if (!entry) {
          complete('请使用新的离线工作区');
          return true;
        }
        const before = entry.text.includes('value = 1;') ? 1 : 2;
        const after = 3 - before;
        const diff = `@@ -2 +2 @@\n-const value = ${before};\n+const value = ${after};\n`;
        const item = { id: randomUUID(), type: 'fileChange', changes: [{ path: entry.file, kind: 'update', diff }] };
        pending = { ...entry, item, before, after, rpc: 'edit-' + randomUUID() };
        notify('item/started', { item });
        send({ id: pending.rpc, method: 'item/fileChange/requestApproval',
          params: { itemId: item.id, threadId, turnId, reason: '离线测试 one.js' } });
      } else return false;
      return true;
    },
  };
};
