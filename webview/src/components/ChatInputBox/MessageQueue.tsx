import { useTranslation } from 'react-i18next';
import type { QueuedMessage } from '../../hooks/useMessageQueue';

export interface MessageQueueProps {
  /** Queue items */
  queue: QueuedMessage[];
  /** Remove item callback */
  onRemove: (id: string) => void;
  onRestore?: (item: QueuedMessage) => void;
}

/**
 * MessageQueue - Displays queued messages above input box
 * Shows numbered list with message preview and close button
 */
export function MessageQueue({ queue, onRemove, onRestore }: MessageQueueProps) {
  const { t } = useTranslation();
  if (queue.length === 0) {
    return null;
  }

  return (
    <div className="message-queue">
      {/* Render in reverse order so newest is at bottom (closest to input) */}
      {[...queue].reverse().map((item, reversedIndex) => {
        // Calculate actual queue position (1-based, from bottom)
        const queuePosition = queue.length - reversedIndex;
        return (
          <div key={item.id} className="message-queue-item">
            <span className="message-queue-number">{queuePosition}</span>
            <span className="message-queue-content" title={item.content}>
              {item.content}
            </span>
            {item.unconfirmed && onRestore && (
              <button type="button" className="message-queue-remove" title={t('common.edit')} onClick={() => onRestore(item)}>
                <span className="codicon codicon-edit" />
              </button>
            )}
            <button
              className="message-queue-remove"
              onClick={() => onRemove(item.id)}
              title="Remove from queue"
            >
              <span className="codicon codicon-close" />
            </button>
          </div>
        );
      })}
    </div>
  );
}

export default MessageQueue;
