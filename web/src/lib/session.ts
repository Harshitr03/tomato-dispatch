import { useSyncExternalStore } from 'react';

const KEY = 'tomato.token';
const listeners = new Set<() => void>();

export const readToken = () => localStorage.getItem(KEY);

export function signIn(token: string) {
  localStorage.setItem(KEY, token);
  for (const listener of listeners) listener();
}

export function signOut() {
  localStorage.removeItem(KEY);
  sessionStorage.clear();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

export const useSignedIn = () => useSyncExternalStore(subscribe, () => readToken() !== null);
