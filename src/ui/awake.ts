/** Keeps the phone from locking itself while friends take their time. Returns the release. */
export function keepAwake(): () => void {
  let lock: WakeLockSentinel | null = null;
  let done = false;
  const hold = async () => {
    if (done || document.visibilityState !== 'visible' || !navigator.wakeLock) return;
    try {
      const l = await navigator.wakeLock.request('screen');
      if (done) void l.release();
      else lock = l;
    } catch { /* low battery, or not allowed */ }
  };
  // The system takes the lock back whenever the page is hidden.
  document.addEventListener('visibilitychange', hold);
  void hold();
  return () => {
    done = true;
    document.removeEventListener('visibilitychange', hold);
    void lock?.release().catch(() => {});
  };
}
