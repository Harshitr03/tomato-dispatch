import { useState } from 'react';

interface Basket {
  counts: Record<string, number>;
  /** Sent as the Idempotency-Key. It changes with the basket, so a retry can never order twice. */
  key: string;
}

const EMPTY = (): Basket => ({ counts: {}, key: crypto.randomUUID() });

function read(storageKey: string): Basket {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey) ?? '') as Basket;
  } catch {
    return EMPTY();
  }
}

export function useBasket(restaurantId: string) {
  const storageKey = `tomato.basket.${restaurantId}`;
  const [basket, setBasket] = useState(() => read(storageKey));

  const save = (next: Basket) => {
    sessionStorage.setItem(storageKey, JSON.stringify(next));
    setBasket(next);
  };
  return {
    counts: basket.counts,
    key: basket.key,
    setCount: (dish: string, count: number) => {
      const { [dish]: _, ...others } = basket.counts;
      save({ counts: count > 0 ? { ...others, [dish]: count } : others, key: crypto.randomUUID() });
    },
    renewKey: () => save({ ...basket, key: crypto.randomUUID() }),
    clear: () => sessionStorage.removeItem(storageKey),
  };
}
