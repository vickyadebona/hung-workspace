/**
 * Remembered-on-this-device settings. Storage can throw (Safari with storage blocked, some private
 * windows), and a preference that can't be saved should never break the app, so every call is guarded.
 */
export const local = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      /* not remembered, that's all */
    }
  },
  json<T>(key: string, fallback: T): T {
    try {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : fallback;
    } catch {
      return fallback;
    }
  },
};
