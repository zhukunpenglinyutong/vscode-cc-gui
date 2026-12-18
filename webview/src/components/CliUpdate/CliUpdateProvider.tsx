import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { isRecord } from '../../../../vscode-webview/pageState';
import { CLI_TOOL_DEFINITIONS, type CliToolId } from '../../types/cliTool';
import { sendBridgeEvent } from '../../utils/bridge';
import { type CliUpdate, useAutoChecks, useCliUpdate } from './useCliUpdate';

// These hints can only be copied. The native bridge independently selects the installer.
export const commands: Partial<Record<CliToolId, string | null>> = {
  codex: 'codex update',
  kimi: 'kimi upgrade',
  opencode: 'opencode upgrade',
  pi: 'pi update',
  omp: 'omp update',
  dsh: null,
  minimax: null,
};

export const phases = ['checking', 'installing', 'verifying'] as const;
// Includes confirmation, active turns in other panels and a second catalog check after download.
export const INSTALL_DEADLINE_MS = 22 * 60_000;
type Phase = typeof phases[number];
interface Step {
  phase: Phase;
  started: number;
}

export interface Job {
  status: 'queued' | Phase | 'updated' | 'busy' | 'failed' | 'changed';
  offer: CliUpdate;
  sessionId?: string | null;
  version?: string;
  steps?: Step[];
  finished?: number;
}

interface Props {
  provider: string;
  sessionId: string | null;
  busy: boolean;
  chat: boolean;
  children: ReactNode;
}

function useController({ provider, sessionId, busy, chat }: Props) {
  const enabled = useAutoChecks();
  const tool = CLI_TOOL_DEFINITIONS.find(item => item.id === provider && item.id in commands);
  const [job, setJob] = useState<Job>();
  const pending = useRef<(() => void) | undefined>(undefined);
  const codexBusy = provider === 'codex' && busy;
  const current = useCliUpdate(tool?.id, true, !enabled || !chat || (!!job && provider === 'codex'));
  // Settings can update Codex while the chat belongs to another provider.
  const manualCodex = useCliUpdate(provider === 'codex' ? undefined : 'codex', false);
  const codex = provider === 'codex' ? current : manualCodex;
  const { reset } = codex;

  const install = useCallback((offer: CliUpdate) => {
    if (!offer.homebrew || !offer.updateAvailable || pending.current) return;
    const requestId = crypto.randomUUID();
    let steps: Step[] = [{ phase: 'checking', started: Date.now() }];
    const timeout = setTimeout(() => finish('failed'), INSTALL_DEADLINE_MS);
    function clear() {
      clearTimeout(timeout);
      pending.current = undefined;
      if (window.onCliUpdateInstall === receive) delete window.onCliUpdateInstall;
    }
    function finish(status: Job['status'], version?: string) {
      clear();
      setJob({ offer, status, version, steps, finished: Date.now() });
    }
    function receive(json: string) {
      try {
        const reply: unknown = JSON.parse(json);
        if (!isRecord(reply) || pending.current !== clear || reply.id !== 'codex' || reply.requestId !== requestId) return;
        if (reply.status === 'installing' || reply.status === 'verifying') {
          if (phases.indexOf(reply.status) <= phases.indexOf(steps.at(-1)?.phase ?? 'checking')) return;
          steps = [...steps, { phase: reply.status, started: Date.now() }];
          setJob({ offer, status: reply.status, steps });
        } else if (reply.status === 'updated' && reply.version === latestVersion) {
          finish('updated', reply.version);
        } else if (reply.status === 'cancelled') {
          clear();
          setJob(undefined);
        } else if (reply.status === 'failed' || reply.status === 'busy' || reply.status === 'changed') {
          finish(reply.status);
        }
      } catch {
        // Ignore malformed or unrelated replies until the request expires.
      }
    }
    pending.current = clear;
    setJob({ offer, status: 'checking', steps });
    window.onCliUpdateInstall = receive;
    const { currentVersion, latestVersion } = offer;
    const payload = JSON.stringify({ id: 'codex', requestId, currentVersion, latestVersion });
    if (window.__ccguiPageState) {
      void window.__ccguiRequest?.('install_cli_update:' + payload).catch(() => false).then(accepted => {
        if (!accepted && pending.current === clear) finish('changed');
      });
      if (!window.__ccguiRequest) finish('failed');
    } else if (!sendBridgeEvent('install_cli_update', payload)) finish('failed');
  }, []);

  useEffect(() => {
    function retire() {
      pending.current?.();
      setJob(undefined);
    }
    window.addEventListener('ccgui-binding', retire);
    return () => {
      window.removeEventListener('ccgui-binding', retire);
      pending.current?.();
    };
  }, []);

  // Keep the queue across settings navigation, never across session/provider changes or reloads.
  useEffect(() => {
    if (job?.status !== 'queued') return;
    if (provider !== 'codex' || (job.sessionId != null && job.sessionId !== sessionId)) {
      setJob(undefined);
      return;
    }
    if (job.sessionId == null && sessionId != null) {
      setJob({ ...job, sessionId });
      return;
    }
    if (codexBusy) return;
    const timer = setTimeout(() => install(job.offer), 500);
    return () => clearTimeout(timer);
  }, [codexBusy, install, job, provider, sessionId]);

  useEffect(() => {
    if (job?.status !== 'updated') return;
    reset();
    const timer = setTimeout(() => setJob(undefined), 10_000);
    return () => clearTimeout(timer);
  }, [job, reset]);

  function clearJob() {
    if (!pending.current) setJob(undefined);
  }

  function request(offer: CliUpdate) {
    if (codexBusy) setJob({ offer, sessionId, status: 'queued' });
    else install(offer);
  }

  return { tool, current, codex, job, codexBusy, request, clearJob };
}

const UpdateContext = createContext<ReturnType<typeof useController> | null>(null);
export const useUpdateController = () => useContext(UpdateContext);

export function CliUpdateProvider(props: Props) {
  const controller = useController(props);
  return <UpdateContext.Provider value={controller}>{props.children}</UpdateContext.Provider>;
}
