// Synthetic SDK boundary for the disposable session profile. Never executes a tool.
import { randomUUID } from 'node:crypto';

async function decide(options, message) {
  const question = /ask/i.test(message);
  if (/plan/i.test(message)) {
    const preToolUse = options.hooks.PreToolUse[0].hooks[0];
    await preToolUse({ tool_name: 'EnterPlanMode', tool_input: {} });
    const result = await preToolUse({ tool_name: 'ExitPlanMode', tool_input: { plan: '仅演示离线计划审批。' } });
    return result.hookSpecificOutput.permissionDecision === 'allow' ? '计划已批准' : '计划已拒绝';
  }
  const decision = question
    ? await options.canUseTool('AskUserQuestion', { questions: [{
      header: '离线问答', question: '请选择颜色', multiSelect: false,
      options: [{ label: '蓝', description: '海洋' }, { label: '绿', description: '森林' }],
    }] })
    : await options.canUseTool('Bash', { command: 'echo CCGUI-offline', description: '仅模拟审批，不执行命令' });
  if (decision.behavior !== 'allow') return '已拒绝';
  return question ? '已回答' : '已允许';
}

export function query({ prompt, options }) {
  const preview = process.env.CCGUI_OFFLINE_PREVIEW;
  const session = options.resume || randomUUID();
  let release;
  const closed = new Promise(resolve => { release = resolve; });
  let pending = false;
  const applied = {};
  const result = (text, uuid) => ({
    type: 'result', subtype: 'success', session_id: session, is_error: false,
    user_message_uuid: uuid, result: text,
  });
  async function* read() {
    for await (const user of prompt) {
      const message = user.message.content.map(block => block.text || '').join(' ');
      if (preview && /\bcrash\b/i.test(message)) process.exit(23);
      if (pending && user.uuid) {
        pending = false;
        if (/unconfirmed/i.test(message)) {
          yield result('首轮结束');
          continue;
        }
        if (/defer/i.test(message)) yield result('首轮结束');
        const cancelled = /reject/i.test(message);
        yield { type: 'command_lifecycle', state: cancelled ? 'cancelled' : 'started', command_uuid: user.uuid };
        if (cancelled) {
          yield result('首轮结束');
          continue;
        }
      } else {
        yield { type: 'system', subtype: 'init', session_id: session, model: options.model };
      }
      const decision = /approve/i.test(message) ? await decide(options, message) : '';
      const hold = /hold/i.test(message);
      const text = ['Claude', hold ? '等待停止' : '离线回复', applied.ultracode ? 'Ultracode' : '',
        options.env?.ANTHROPIC_AUTH_TOKEN === 'demo-only' ? 'Demo' : '', decision, session.slice(0, 8)].filter(Boolean).join(' ');
      yield { type: 'assistant', uuid: randomUUID(), session_id: session, message: {
        role: 'assistant', model: options.model, content: [{ type: 'text', text }],
        usage: { input_tokens: 21, output_tokens: 8 },
      } };
      if (hold) {
        if (preview) {
          pending = true;
          continue;
        }
        await closed;
        return;
      }
      yield result(text, user.uuid);
    }
  }
  const stream = read();
  return Object.assign(stream, {
    close: release,
    async getContextUsage() {
      return { model: 'offline', categories: [{ name: 'Messages', color: '#888', tokens: 29 }],
        totalTokens: 29, maxTokens: 200000, percentage: 0.0145 };
    },
    ...(preview === 'current' ? {
      async cancelAsyncMessage() { return false; },
      async initializationResult() { return { claude_code_version: '2.1.311' }; },
      async applyFlagSettings(settings) { Object.assign(applied, settings); },
      async getSettings() { return { applied }; },
    } : {}),
    async interrupt() { pending = false; release(); },
    async setModel(model) { options.model = model; },
    async setPermissionMode() {},
    async setMaxThinkingTokens() {},
  });
}
