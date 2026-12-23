const SOUND_STORAGE_KEY = "one-ui:sound";
let soundEnabledCache: boolean | null = null;
const soundListeners = new Set<() => void>();

export function isSoundEnabled(): boolean {
  if (typeof window === "undefined") return true;
  if (soundEnabledCache === null) {
    try {
      soundEnabledCache = window.localStorage.getItem(SOUND_STORAGE_KEY) !== "0";
    } catch {
      soundEnabledCache = true;
    }
  }
  return soundEnabledCache;
}

export function setSoundEnabled(enabled: boolean) {
  soundEnabledCache = enabled;
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(SOUND_STORAGE_KEY, enabled ? "1" : "0");
    } catch {
      // ignore storage errors in restricted browsing modes
    }
  }
  soundListeners.forEach((listener) => listener());
}

export function toggleSound(): boolean {
  const next = !isSoundEnabled();
  setSoundEnabled(next);
  return next;
}

export function subscribeSoundEnabled(listener: () => void) {
  soundListeners.add(listener);
  return () => {
    soundListeners.delete(listener);
  };
}
