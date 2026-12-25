import { useSyncExternalStore } from 'react';

const KEY = 'tomato.token';
const listeners = new Set<() => void>();

export const readToken = () => localStorage.getItem(KEY);

export function signIn(token: string) {
  localStorage.setItem(KEY, token);
  for (const listener of listeners) listener();
}

/** For a token the server no longer accepts. The basket stays, so signing in again can pick it up. */
export function expireSession() {
  localStorage.removeItem(KEY);
  for (const listener of listeners) listener();
}

export function signOut() {
  sessionStorage.clear();
  expireSession();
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
