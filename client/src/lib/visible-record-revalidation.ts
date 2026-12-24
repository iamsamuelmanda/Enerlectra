// A foreground read, not a polling loop. Returning to a tab can generate focus,
// visibility and online events together; coalesce them without scheduling an
// extra read later. Callers still own read scope and decide when edits are active.
export function subscribeToVisibleRecordReads({
  document: tab, window: screen, read, isSafe, now = () => Date.now(),
}: {
  document: Pick<Document,'visibilityState'|'addEventListener'|'removeEventListener'>;
  window: Pick<Window,'addEventListener'|'removeEventListener'>;
  read: () => void | Promise<void>;
  isSafe: () => boolean;
  now?: () => number;
}) {
  let lastStart = -Infinity;
  let pending = false;
  let active = true;
  const revalidate = () => {
    const time = now();
    if (tab.visibilityState !== 'visible' || pending || time - lastStart < 1000 || !isSafe()) return;
    pending = true;
    void Promise.resolve().then(() => {
      if (!active || tab.visibilityState !== 'visible' || !isSafe()) return;
      lastStart = time;
      return read();
    }).catch(() => undefined).finally(() => { pending = false; });
  };
  screen.addEventListener('focus', revalidate);
  screen.addEventListener('online', revalidate);
  tab.addEventListener('visibilitychange', revalidate);
  return () => {
    active = false;
    screen.removeEventListener('focus', revalidate);
    screen.removeEventListener('online', revalidate);
    tab.removeEventListener('visibilitychange', revalidate);
  };
}
