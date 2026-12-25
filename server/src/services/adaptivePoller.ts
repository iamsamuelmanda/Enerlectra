// A single-flight background loop that polls quickly while there is work and slowly while there is
// none, and can be woken at once when new work is signalled.
//
// - While a run finds work, or within `activeWindowMs` of a wake-up, it repeats every `activeMs`.
// - Otherwise the gap doubles after each empty run, up to `idleMaxMs`.
// - `wake()` runs it straight away (or right after the current run), no sooner than
//   `minWakeGapMs` after the previous run started, so a burst of signals costs one run.
export type AdaptivePollerOptions = {
  /** One pass. Resolves to how many items it handled; any number above 0 counts as work found. */
  run: () => Promise<number>;
  activeMs: number;
  idleMaxMs: number | (() => number);
  activeWindowMs?: number;
  minWakeGapMs?: number;
  /** Run once immediately at start (default true). */
  runAtStart?: boolean;
  onError?: (error: unknown) => void;
  now?: () => number;
};

export type AdaptivePoller = { wake: () => void; stop: () => Promise<void> };

export function startAdaptivePoller(options: AdaptivePollerOptions): AdaptivePoller {
  const now = options.now ?? Date.now;
  const activeMs = Math.max(10, options.activeMs);
  const idleMax = () => Math.max(activeMs, typeof options.idleMaxMs === 'function' ? options.idleMaxMs() : options.idleMaxMs);
  const activeWindowMs = options.activeWindowMs ?? 120_000;
  const minWakeGapMs = options.minWakeGapMs ?? 0;
  const onError = options.onError ?? (() => undefined);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: Promise<void> | null = null;
  let wakePending = false;
  let lastActiveAt = now();
  let lastRunAt = Number.NEGATIVE_INFINITY;
  let gap = activeMs;

  const schedule = (ms: number) => {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(runOnce, Math.max(0, ms));
    timer.unref?.();
  };

  const nextGap = (foundWork: boolean) => {
    if (foundWork || now() - lastActiveAt < activeWindowMs) gap = activeMs;
    else gap = Math.min(Math.max(gap * 2, activeMs), idleMax());
    return gap;
  };

  function runOnce() {
    timer = null;
    if (stopped || inFlight) return;
    lastRunAt = now();
    let foundWork = false;
    inFlight = Promise.resolve()
      .then(() => options.run())
      .then((handled) => { foundWork = handled > 0; if (foundWork) lastActiveAt = now(); })
      .catch(onError)
      .finally(() => {
        inFlight = null;
        if (stopped) return;
        if (wakePending) { wakePending = false; scheduleWake(); } else schedule(nextGap(foundWork));
      });
  }

  function scheduleWake() {
    gap = activeMs;
    schedule(Math.max(0, lastRunAt + minWakeGapMs - now()));
  }

  const wake = () => {
    if (stopped) return;
    lastActiveAt = now();
    if (inFlight) { wakePending = true; return; }
    scheduleWake();
  };

  if (options.runAtStart === false) schedule(activeMs); else runOnce();

  return {
    wake,
    stop: async () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      if (inFlight) await inFlight;
    },
  };
}
