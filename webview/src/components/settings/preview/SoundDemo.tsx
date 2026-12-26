import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { confirmChange } from '../../../../../vscode-webview/chatPreferences';
import { Icon } from './MockWindow';

export default function SoundDemo() {
  const { t } = useTranslation();
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  async function listen() {
    setPlaying(true);
    setFailed(!await confirmChange('test_sound:'));
    setPlaying(false);
  }
  return <div className="sp-sound">
    <button type="button" className="sp-outline" disabled={playing} onClick={listen}>
      <Icon name="volume-2" />{t('preview.listen')}
    </button>
    {failed && <small role="alert">{t('preview.soundError')}</small>}
  </div>;
}
