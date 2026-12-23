import { MathUtils } from 'three';

// The approved proof templates carry the front print on +Y and the back on -Y.
// Keep the same azimuth when flipping under the box so the back reads upright.
const poses = {
  front: { yaw: 0, pitch: 62, action: 'close' },
  back: { yaw: 0, pitch: -70, action: 'close' },
  left: { yaw: -36, pitch: 37 },
  right: { yaw: 36, pitch: 37 },
  top: { yaw: 0, pitch: 88 },
  inside: { yaw: -8, pitch: 57, action: 'open' },
};

export function createProofPresets({ controls, front, getState, restore, fitZoom, flipModel }) {
  let id = '', transition = null;
  let flipped = false, amount = 0;
  const poseFor = key => flipModel && key === 'back' ? { ...poses.back, pitch: 70 } : poses[key];
  function cancel() {
    id = '';
    transition = null;
  }
  controls.addEventListener('start', cancel);
  return {
    get id() { return id; },
    get flipped() { return flipped; },
    get moving() { return !!transition || (!!flipModel && amount !== Number(flipped)); },
    reset() {
      cancel();
      flipped = false;
      amount = 0;
      flipModel?.(0);
    },
    cancel,
    select(key, animation) {
      if (!Object.hasOwn(poses, key)) return;
      const pose = poseFor(key), from = getState();
      flipped = !!flipModel && key === 'back';
      const turn = MathUtils.degToRad(front + pose.yaw) - from.yaw;
      id = key;
      transition = {
        from, elapsed: 0, turn: Math.atan2(Math.sin(turn), Math.cos(turn)),
        pitch: MathUtils.degToRad(pose.pitch),
      };
      if (pose.action) animation?.[pose.action]();
    },
    update(delta, reframe = false) {
      // Finish turning even if a touch takes over the orbit midway.
      if (flipModel && amount !== Number(flipped)) {
        amount = MathUtils.clamp(amount + (flipped ? delta : -delta) / .65, 0, 1);
        flipModel(MathUtils.smoothstep(amount, 0, 1) * Math.PI);
      }
      if (!id || (!transition && !reframe)) return;
      const pitch = transition?.pitch ?? MathUtils.degToRad(poseFor(id).pitch);
      const zoom = fitZoom(pitch);
      // The lid may still be moving after the orbit finishes.
      if (!transition) {
        restore({ yaw: MathUtils.degToRad(front + poses[id].yaw), pitch, zoom });
        return;
      }
      const { from, turn } = transition;
      transition.elapsed += delta;
      const t = MathUtils.smoothstep(transition.elapsed, 0, .65);
      restore({
        yaw: from.yaw + turn * t,
        pitch: MathUtils.lerp(from.pitch, pitch, t),
        zoom: MathUtils.lerp(from.zoom, zoom, t),
        pan: from.pan?.map(x => x * (1 - t)),
      });
      if (t === 1) transition = null;
    },
  };
}
