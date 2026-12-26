import { useEffect, useLayoutEffect, useState, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import styles from './style.module.less';
import { ProviderModelIcon } from '../shared/ProviderModelIcon';
import { useVisibleProviders } from '../../hooks/useCliProviderVisibility';
import { getAppViewport } from '../../utils/viewport';

const ROOT_STYLE: React.CSSProperties = {
  position: 'relative',
  display: 'inline-flex',
  flexDirection: 'column',
  alignItems: 'center',
};

const DROPDOWN_STYLE: React.CSSProperties = {
  position: 'fixed',
  transform: 'translateX(-50%)',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  zIndex: 10000,
};
// The centered entry animation repeats the inline `translateX(-50%)` above; the
// default `.selector-dropdown` keyframes would drop it and jump the menu.
const DROPDOWN_CLASS = 'selector-dropdown provider-dropdown selector-dropdown--centered';

function getProviderOptionStyle(enabled: boolean): React.CSSProperties {
  return {
    opacity: enabled ? 1 : 0.5,
    cursor: enabled ? 'pointer' : 'not-allowed',
  };
}

interface BlinkingLogoProps {
  /** Runtime CLI provider id (claude / codex / opencode / …). Icon follows CLI, not model. */
  provider: string;
  onProviderChange?: (providerId: string) => void;
}

export const BlinkingLogo = ({ provider, onProviderChange }: BlinkingLogoProps) => {
  const { t } = useTranslation();
  const [displayProvider, setDisplayProvider] = useState(provider);
  const [animationState, setAnimationState] = useState<'idle' | 'closing' | 'opening'>('idle');

  // Dropdown state
  const [isOpen, setIsOpen] = useState(false);
  const [showToast, setShowToast] = useState(false);
  const [toastMessage, setToastMessage] = useState('');
  const dropdownRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const visibleProviders = useVisibleProviders();

  // Render-time adjustment on provider change: start the close animation
  // (unless one is already running). Same transitions the old prop-change
  // effect produced, without an extra commit.
  const [prevProvider, setPrevProvider] = useState(provider);
  if (prevProvider !== provider) {
    setPrevProvider(provider);
    if (animationState === 'idle' || animationState === 'opening') {
      setAnimationState('closing');
    }
  }

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;

    if (animationState === 'closing') {
      timer = setTimeout(() => {
        setDisplayProvider(provider);
        setAnimationState('opening');
      }, 200);
    } else if (animationState === 'opening') {
      timer = setTimeout(() => {
        setAnimationState('idle');
      }, 200);
    }

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [animationState, provider]);

  // Leave the transcript's scroll area so the footer cannot clip the last providers.
  useLayoutEffect(() => {
    const menu = dropdownRef.current;
    const anchor = menu?.parentElement;
    if (!isOpen || !menu || !anchor) return;
    const position = () => {
      const rect = anchor.getBoundingClientRect();
      const { top, left, height, fixedPosDivisor: scale } = getAppViewport();
      const y = (rect.bottom - top) / scale + 8;
      menu.style.left = `${(rect.left + rect.width / 2 - left) / scale}px`;
      menu.style.top = `${y}px`;
      menu.style.maxHeight = `${Math.max(0, height / scale - y - 8)}px`;
    };
    position();
    const scroller = anchor.closest('.messages-container');
    const observer = new ResizeObserver(position);
    if (scroller) observer.observe(scroller);
    scroller?.addEventListener('scroll', position);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      scroller?.removeEventListener('scroll', position);
      window.removeEventListener('resize', position);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleClickOutside = (e: MouseEvent) => {
      if (e.target instanceof Node && !dropdownRef.current?.contains(e.target) && !containerRef.current?.contains(e.target)) {
        setIsOpen(false);
      }
    };

    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setIsOpen(false);
      containerRef.current?.focus();
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [isOpen]);

  const handleToggle = (e: React.SyntheticEvent) => {
    if (!onProviderChange) return;
    e.stopPropagation();
    setIsOpen(open => !open);
  };

  const showToastMessage = (message: string) => {
    setToastMessage(message);
    setShowToast(true);
    setTimeout(() => {
      setShowToast(false);
    }, 1500);
  };

  const handleSelect = (providerId: string) => {
    const selected = visibleProviders.find(p => p.id === providerId);
    if (!selected) return;

    setIsOpen(false);
    if (providerId === provider) return;
    if (!selected.enabled) {
      showToastMessage(t('settings.provider.featureComingSoon'));
      return;
    }
    onProviderChange?.(providerId);
  };

  const getProviderLabel = (providerId: string) => {
    return t(`providers.${providerId}.label`);
  };

  const logoStyle: React.CSSProperties = {
    cursor: onProviderChange ? 'pointer' : 'default',
  };

  return (
    <div style={ROOT_STYLE}>
      <div
        ref={containerRef}
        className={`${styles.container} ${styles[animationState]}`}
        onClick={handleToggle}
        style={logoStyle}
        role={onProviderChange ? 'button' : undefined}
        aria-label={onProviderChange ? `${t('config.switchProvider')}: ${getProviderLabel(provider)}` : undefined}
        aria-expanded={onProviderChange ? isOpen : undefined}
        tabIndex={onProviderChange ? 0 : undefined}
        onKeyDown={(e) => {
          if (onProviderChange && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            handleToggle(e);
          }
        }}
      >
        <ProviderModelIcon
          providerId={displayProvider}
          size={displayProvider === 'codex' ? 64 : 58}
          colored
        />
      </div>

      {isOpen && (
        <div
          ref={dropdownRef}
          className={DROPDOWN_CLASS}
          style={DROPDOWN_STYLE}
        >
          {visibleProviders.map((p) => (
            <div
              key={p.id}
              data-provider-id={p.id}
              aria-pressed={p.id === provider}
              className={`selector-option ${p.id === provider ? 'selected' : ''} ${!p.enabled ? 'disabled' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                handleSelect(p.id);
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  handleSelect(p.id);
                }
              }}
              style={getProviderOptionStyle(!!p.enabled)}
            >
              <ProviderModelIcon providerId={p.id} size={16} colored />
              <span>{getProviderLabel(p.id)}</span>
              <span className="provider-option-trailing">
                {p.id === provider && (
                  <span className="provider-active-dot" aria-hidden="true" />
                )}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Toast notification */}
      {showToast && (
        <div className="selector-toast">
          {toastMessage}
        </div>
      )}
    </div>
  );
};
