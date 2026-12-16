import { has1MContextSuffix } from '../../components/ChatInputBox/types';

interface TemplateSelection {
  provider: 'claude' | 'codex';
  model: string;
  permissionMode: string;
  reasoningEffort: string;
}

declare global {
  interface Window {
    __CCGUI_SESSION_TEMPLATE__?: TemplateSelection | null;
  }
}

// Only the new editor receives this seed. The existing restoration code validates
// the selected model and mode against the provider's available options.
export function templateSelection(saved: Record<string, unknown>, template?: TemplateSelection | null) {
  if (!template) return saved;
  const { provider, model, permissionMode, reasoningEffort } = template;
  return {
    ...saved,
    provider,
    [`${provider}Model`]: model,
    [`${provider}PermissionMode`]: permissionMode,
    ...(provider === 'claude' && { longContextEnabled: has1MContextSuffix(model) }),
    reasoningEffort,
  };
}
