import { useUIState } from '../webview/src/contexts/UIStateContext';
import CliSection from '../webview/src/components/settings/CliSection';

export default function DependenciesSettings({ currentProvider }: { currentProvider: string }) {
  const { addToast } = useUIState();
  return <CliSection addToast={addToast} activeProvider={currentProvider} />;
}
