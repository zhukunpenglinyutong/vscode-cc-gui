import { useEffect, useLayoutEffect, useState } from 'react';
import { receiveHooks } from '../../../../vscode-webview/hooksProtocol';
import HooksSettingsSection from './HooksSettingsSection';
import { useHookManagement } from './hooks/useHookManagement';

function ScopedHooks() {
  const management = useHookManagement();
  const { loadHooks } = management;
  useLayoutEffect(() => {
    const receive = (value: unknown) => receiveHooks(management, value);
    window.onHookResult = receive;
    return () => {
      if (window.onHookResult === receive) delete window.onHookResult;
    };
  }, [management]);
  useEffect(loadHooks, [loadHooks]);
  return <HooksSettingsSection management={management} />;
}

export default function HooksSection() {
  const [binding, setBinding] = useState(window.__ccguiBinding);
  useEffect(() => {
    const switchPage = () => setBinding(window.__ccguiBinding);
    window.addEventListener('ccgui-binding', switchPage);
    return () => window.removeEventListener('ccgui-binding', switchPage);
  }, []);
  return <ScopedHooks key={binding} />;
}
