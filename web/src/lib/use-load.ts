import { useCallback, useEffect, useState } from 'react';

export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>, key = '') {
  const [state, setState] = useState<{ data?: T; error?: Error }>({});
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    load(abort.signal).then(
      (data) => setState({ data }),
      (error: Error) => {
        if (!abort.signal.aborted) setState((previous) => ({ data: previous.data, error }));
      },
    );
    return () => abort.abort();
    // `load` is a new function on every render; `key` says when it really differs.
  }, [key, attempt]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  return { ...state, reload };
}
