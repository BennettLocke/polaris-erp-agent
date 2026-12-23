import { AnimationMixer, LoopOnce } from 'three';

// Exported clips share seconds, not individual normalized clip progress.
export function createBoxAnimation(root, clips = []) {
  const usable = clips.filter(clip => Number.isFinite(clip.duration) && clip.duration > 0 && clip.tracks.length);
  if (!usable.length) return null;
  const mixer = new AnimationMixer(root);
  const actions = usable.map(clip => {
    const action = mixer.clipAction(clip);
    action.setLoop(LoopOnce, 1);
    action.clampWhenFinished = true;
    action.play();
    action.paused = true;
    return action;
  });
  const duration = Math.max(...usable.map(clip => clip.duration));
  let time = duration;
  let target = duration;
  let disposed = false;
  const clamp = value => Math.min(duration, Math.max(0, Number.isFinite(value) ? value : duration));

  function sample(value) {
    if (disposed) return;
    for (const action of actions) {
      action.enabled = true;
      action.paused = true;
      action.time = Math.min(clamp(value), action.getClip().duration);
    }
    mixer.update(0);
    root.updateMatrixWorld(true);
  }

  sample(time);
  return {
    sample,
    getSampleTimes() {
      return usable.flatMap(clip => clip.tracks.flatMap(track => Array.from(track.times)));
    },
    getState() {
      const moving = Math.abs(target - time) > 1e-6;
      return {
        time, duration, clipCount: actions.length, moving, openness: 1 - time / duration,
        pose: moving ? (target === 0 ? 'opening' : 'closing') : time === 0 ? 'open' : time === duration ? 'closed' : 'paused',
      };
    },
    toggle() {
      if (disposed) return;
      target = Math.abs(target - time) > 1e-6 ? (target === 0 ? duration : 0) : time === 0 ? duration : 0;
    },
    open() { if (!disposed) target = 0; },
    close() { if (!disposed) target = duration; },
    seek(value) {
      if (disposed) return;
      time = target = clamp(value);
      sample(time);
    },
    update(delta) {
      if (disposed || time === target || !Number.isFinite(delta) || delta <= 0) return false;
      time = target > time ? Math.min(target, time + delta) : Math.max(target, time - delta);
      if (Math.abs(target - time) < 1e-6) time = target;
      sample(time);
      return true;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
    },
  };
}
