// Screen-centre x/z moves while scanning. Only the table height should stay fixed.
export function createPlaneLock() {
  let height, started, lastAt, stamp, count;
  const reset = () => { height = started = lastAt = stamp = null; count = 0; };
  reset();
  return {
    reset,
    sample(hit, timestamp, now) {
      const y = hit?.[13];
      if (!Number.isFinite(y) || !Number.isFinite(timestamp)) { reset(); return false; }
      if (lastAt !== null && (now - lastAt > 250 || timestamp < stamp || Math.abs(height - y) > .012)) reset();
      if (stamp !== timestamp) {
        height ??= y; started ??= now; lastAt = now; stamp = timestamp; count++;
      }
      return count >= 6 && lastAt - started >= 350;
    },
    accepts(hit) {
      return height !== null && count >= 6 && lastAt - started >= 350 && Math.abs(hit?.[13] - height) <= .012;
    },
  };
}
