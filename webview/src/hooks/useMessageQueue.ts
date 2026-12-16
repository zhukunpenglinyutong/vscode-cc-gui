import { useState, useCallback, useEffect, useRef } from 'react';
import { readQueue, savePageState } from '../contexts/pageState';
import type { Attachment, QueuedMessage, SubmitChatMessage } from '../components/ChatInputBox/types';

export type { QueuedMessage } from '../components/ChatInputBox/types';

export interface UseMessageQueueOptions {
  /** Whether AI is currently processing */
  isLoading: boolean;
  /** Callback to execute a message */
  onExecute: SubmitChatMessage;
}

export interface UseMessageQueueReturn {
  /** Current queue */
  queue: QueuedMessage[];
  /** Add message to queue */
  enqueue: (content: string, attachments?: Attachment[]) => void;
  /** Remove message from queue by id */
  dequeue: (id: string) => void;
  /** Clear entire queue */
  clearQueue: () => void;
  /** Whether queue has items */
  hasQueuedMessages: boolean;
}

/**
 * Hook for managing message queue
 * Automatically executes next message when loading completes
 */
export function useMessageQueue({
  isLoading,
  onExecute,
}: UseMessageQueueOptions): UseMessageQueueReturn {
  const [queue, setQueue] = useState(() => {
    const restored = readQueue();
    if (restored.length && !isLoading) restored[0] = { ...restored[0], unconfirmed: true };
    return restored;
  });
  const sending = useRef<string | null>(null);
  useEffect(() => () => { sending.current = null; }, []);
  useEffect(() => {
    savePageState({ queue: queue.map(item =>
      item.id === sending.current ? { ...item, unconfirmed: true } : item) });
  }, [queue]);

  // Generate unique ID
  const generateId = useCallback(() => {
    return `queue-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
  }, []);

  // Add message to queue
  const enqueue = useCallback((content: string, attachments?: Attachment[]) => {
    const newItem: QueuedMessage = {
      id: generateId(),
      content,
      attachments,
      queuedAt: Date.now(),
    };
    setQueue(prev => [...prev, newItem]);
  }, [generateId]);

  // Remove message from queue
  const dequeue = useCallback((id: string) => {
    setQueue(prev => {
      const remaining = prev.filter(item => item.id !== id);
      // Restoring an unconfirmed entry for editing is not authorization to
      // execute its dependent follow-ups ahead of the edited request.
      if (remaining.length && prev[0]?.id === id && prev[0].unconfirmed) {
        remaining[0] = { ...remaining[0], unconfirmed: true };
      }
      return remaining;
    });
  }, []);

  // Clear entire queue
  const clearQueue = useCallback(() => {
    sending.current = null;
    setQueue([]);
  }, []);

  // Save the uncertain outcome before handing the message to the transport.
  // A reload during acceptance may recover the draft but must not retry it.
  useEffect(() => {
    const next = queue[0];
    if (isLoading || !next || next.unconfirmed || sending.current) return;
    sending.current = next.id;
    savePageState({ queue: [{ ...next, unconfirmed: true }, ...queue.slice(1)] });
    const finish = (accepted: boolean) => {
      if (sending.current !== next.id) return;
      sending.current = null;
      if (accepted) dequeue(next.id);
      else setQueue(items => items.map(item => item.id === next.id ? { ...item, unconfirmed: true } : item));
    };
    try {
      const receipt = onExecute(next.content, next.attachments);
      if (receipt instanceof Promise) void receipt.then(finish, () => finish(false));
      else finish(receipt !== false);
    } catch {
      finish(false);
    }
  }, [isLoading, queue, onExecute, dequeue]);

  return {
    queue,
    enqueue,
    dequeue,
    clearQueue,
    hasQueuedMessages: queue.length > 0,
  };
}
