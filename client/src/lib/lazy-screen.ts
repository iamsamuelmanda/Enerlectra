import { lazy, type ComponentType } from 'react';

/**
 * A screen whose code downloads the first time it is opened, instead of with the
 * whole app. After a new release, a page that was already open may ask for a screen
 * file that no longer exists; then the app reloads once to pick up the new version
 * instead of showing an error.
 */
const RELOAD_KEY = 'enerlectra.screenReloadAt';

export function isStaleScreenError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /dynamically imported module|Importing a module script failed|error loading dynamically|Failed to fetch dynamically/i.test(message);
}

export function lazyScreen<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await load();
    } catch (error) {
      const last = Number(window.sessionStorage.getItem(RELOAD_KEY) || 0);
      if (isStaleScreenError(error) && Date.now() - last > 60_000) {
        window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
        window.location.reload();
        // Keep the loading state while the page reloads.
        return new Promise<{ default: T }>(() => undefined);
      }
      throw error;
    }
  });
}

/** Fetch the screens people open most, once the first screen is up and the phone is idle. */
export function prefetchScreens(loaders: Array<() => Promise<unknown>>) {
  const run = () => { for (const load of loaders) void load().catch(() => undefined); };
  const idle = (window as Window & { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number }).requestIdleCallback;
  if (idle) idle(run, { timeout: 4000 }); else window.setTimeout(run, 2500);
}
