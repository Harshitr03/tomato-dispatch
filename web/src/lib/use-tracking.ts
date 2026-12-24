import { useEffect, useState } from 'react';
import type { TrackingMessageDto } from '../../../src/dtos/tracking.dto.js';
import { ApiError, send } from './api';
import { isFinished } from './status';

const LONGEST_WAIT_MS = 10_000;

/** Follows an order live, reconnecting until it is finished. */
export function useTracking(orderId: string) {
  const [latest, setLatest] = useState<TrackingMessageDto | null>(null);
  const [connected, setConnected] = useState(true);

  useEffect(() => {
    const abort = new AbortController();
    setLatest(null);

    async function follow() {
      let failures = 0;
      while (!abort.signal.aborted) {
        let received = false;
        try {
          // fetch rather than EventSource, which would put the login token in the address.
          const response = await send(`/api/orders/${orderId}/track`, { signal: abort.signal });
          for await (const message of readEvents(response)) {
            received = true;
            failures = 0;
            setConnected(true);
            setLatest(message);
            if (isFinished(message.status)) return;
          }
        } catch (error) {
          if (abort.signal.aborted) return;
          if (error instanceof ApiError && [400, 401, 403, 404].includes(error.status)) return;
          received = false;
        }
        // Vercel ends a stream every few minutes. That is routine, so it is not shown as a lost connection.
        if (!received) setConnected(false);
        await new Promise((resolve) => setTimeout(resolve, Math.min(LONGEST_WAIT_MS, 500 * 2 ** failures++)));
      }
    }
    void follow();
    return () => abort.abort();
  }, [orderId]);

  return { latest, connected };
}

async function* readEvents(response: Response): AsyncGenerator<TrackingMessageDto> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += value;
      const events = buffer.split('\n\n');
      buffer = events.pop()!;
      for (const event of events) {
        if (event.startsWith('data: ')) yield JSON.parse(event.slice(6)) as TrackingMessageDto;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
