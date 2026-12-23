// VK has no documented per-camera tracking-confidence property. Treat invalid,
// stopped or stale frames/removed planes conservatively instead of inventing one.
export function createArTracking({ now = () => Date.now(), staleMs = 750, scanMs = 20000 } = {}) {
  let startedAt = now(), lastFreshAt = startedAt, timestamp = null;
  let phase = 'scanning', placed = false, showModel = false;
  const getState = () => ({ phase, placed, showModel });
  return {
    getState,
    update({ valid, timestamp: nextTimestamp, hit, now: time = now() }) {
      if (valid && (nextTimestamp === undefined || nextTimestamp !== timestamp)) {
        timestamp = nextTimestamp; lastFreshAt = time;
      }
      if (!valid || time - lastFreshAt > staleMs) {
        phase = 'lost'; placed = false;
        showModel = false;
        return getState();
      }
      if (placed) { phase = 'placed'; showModel = true; }
      else if (hit) { phase = 'ready-to-place'; showModel = false; }
      else { phase = phase === 'lost' ? 'lost' : time - startedAt >= scanMs ? 'scan-timeout' : 'scanning'; showModel = false; }
      return getState();
    },
    place() {
      if (phase !== 'ready-to-place') return false;
      placed = true; showModel = true; phase = 'placed'; return true;
    },
    lose() { phase = 'lost'; placed = false; showModel = false; },
    rePlace(time = now()) { startedAt = time; placed = false; showModel = false; phase = 'scanning'; },
  };
}
