// Small, allocation-free easing helpers for per-frame animation inside useFrame.

/** Frame-rate independent exponential approach: moves `current` toward `target`. */
export function approach(current: number, target: number, lambda: number, dt: number): number {
  return target + (current - target) * Math.exp(-lambda * dt);
}

/**
 * Critically damped spring (the "smooth damp" used in game cameras). Starts
 * gently, never overshoots, and settles in roughly `smoothTime` seconds.
 * `vel` is read and written at `vel[i]` so many springs can share one array.
 */
export function smoothDamp(current: number, target: number, vel: Float32Array | number[], i: number, smoothTime: number, dt: number): number {
  const omega = 2 / Math.max(0.0001, smoothTime);
  const x = omega * dt;
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = current - target;
  const temp = (vel[i] + omega * change) * dt;
  vel[i] = (vel[i] - omega * temp) * exp;
  return target + (change + temp) * exp;
}

/** Signed shortest difference between two angles in radians. */
export function angleDelta(from: number, to: number): number {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
