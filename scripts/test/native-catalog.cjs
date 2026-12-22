// The offline peer never launches configured tools or connects to a provider.
const { existsSync } = require('node:fs');
const { join } = require('node:path');

module.exports = function catalog(method, cwd, result, fail, params) {
  const legacy = process.env.CCGUI_OFFLINE_PREVIEW === 'legacy';
  const skill = { name: 'fixture-review', path: join(cwd, '.agents/skills/fixture-review/SKILL.md') };
  switch (method) {
    case 'model/list':
      result({ data: [
        { model: 'gpt-5.4', displayName: 'GPT-5.4', supportedReasoningEfforts: ['medium', 'high'] },
        { model: 'fixture-ultra', displayName: 'Fixture Ultra', supportedReasoningEfforts: legacy ? ['high'] : ['high', 'ultra'] },
      ] });
      break;
    case 'skills/list':
      if (existsSync(join(cwd, 'skill-error'))) {
        fail({ code: -32000, message: 'Simulated skills catalog failure' });
        break;
      }
      result({ data: [{ cwd, skills: [{ ...skill, enabled: true }], errors: [{ message: 'Damaged test skill' }] }] });
      break;
    case 'turn/start':
      if (!params.input?.some(entry => entry.text === '$fixture-review verify-skill-input')) return false;
      if (params.input.some(entry => entry.type === 'skill' && entry.name === skill.name && entry.path === skill.path)
          && params.effort === (legacy ? 'high' : 'ultra')) return false;
      fail({ code: -32602, message: 'Missing native skill or wrong level' });
      break;
    case 'mcpServerStatus/list':
      result({ data: [{ name: 'fixture', runtimeStatus: 'connected', tools: { echo: {} } }] });
      break;
    case 'config/mcpServer/reload':
      if (existsSync(join(cwd, 'mcp-error'))) fail({ code: -32000, message: 'Simulated MCP failure' });
      else result({});
      break;
    case 'account/rateLimits/read':
      result(legacy ? {} : { rateLimits: { planType: 'plus', primary: { usedPercent: 38, windowDurationMins: 300 },
        secondary: { usedPercent: 59, windowDurationMins: 10080 } } });
      break;
    default:
      return false;
  }
  return true;
};
