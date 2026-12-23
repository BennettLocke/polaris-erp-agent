// Arrival times measure callback cadence only. They cannot substitute for IMU capture times.
export function checkMotionTiming(api, { now = Date.now, duration = 3000 } = {}) {
  const stops = [], report = {};
  let timer, done = false, resolve;
  const result = new Promise(complete => { resolve = complete; });
  function stop() {
    if (done) return;
    done = true;
    clearTimeout(timer);
    for (const release of stops) release();
    resolve(report);
  }
  for (const name of ['Accelerometer', 'Gyroscope']) {
    const stats = report[name] = { samples: 0, hz: 0, maxGapMs: 0, timestamps: false, status: 'missing' };
    const start = 'start' + name, end = 'stop' + name;
    const listen = 'on' + name + 'Change', off = 'off' + name + 'Change';
    if (![start, end, listen, off].every(method => typeof api?.[method] === 'function')) continue;
    let first, previous, lastStamp, continuous = true;
    const sample = event => {
      if (done || ![event?.x, event?.y, event?.z].every(Number.isFinite)) return;
      const arrival = now();
      first ??= arrival;
      stats.samples++; stats.status = 'received';
      continuous &&= Number.isFinite(event.timestamp) && (lastStamp === undefined || event.timestamp > lastStamp);
      stats.timestamps = continuous && stats.samples >= 2;
      lastStamp = event.timestamp;
      if (previous !== undefined) stats.maxGapMs = Math.max(stats.maxGapMs, arrival - previous);
      if (arrival > first) stats.hz = Math.round(1000 * (stats.samples - 1) / (arrival - first));
      previous = arrival;
    };
    const halt = () => { try { api[end]({ fail() {} }); } catch (_) {} };
    stops.push(() => { try { api[off](sample); } catch (_) {} halt(); });
    stats.status = 'no-data';
    try {
      api[listen](sample);
      api[start]({ interval: 'game', success() { if (done) halt(); },
        fail() { if (!done) stats.status = 'failed'; } });
    } catch (_) { stats.status = 'failed'; }
  }
  timer = setTimeout(stop, duration);
  return { result, stop };
}
