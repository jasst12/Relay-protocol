import { useSyncExternalStore } from 'react';

/** Tiny persisted store (localStorage) with React hook support. */
export function createStore<T extends object>(key: string, defaults: T) {
  let state: T = defaults;
  try {
    const raw = localStorage.getItem(key);
    if (raw) state = { ...defaults, ...(JSON.parse(raw) as Partial<T>) };
  } catch {
    /* ignore corrupted storage */
  }
  const listeners = new Set<() => void>();
  const persist = () => {
    try {
      localStorage.setItem(key, JSON.stringify(state));
    } catch {
      /* storage full / private mode */
    }
  };
  return {
    get: () => state,
    set(patch: Partial<T> | ((s: T) => Partial<T>)) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...p };
      persist();
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    use(): T {
      return useSyncExternalStore(
        (l) => {
          listeners.add(l);
          return () => listeners.delete(l);
        },
        () => state,
      );
    },
  };
}
