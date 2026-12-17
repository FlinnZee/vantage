// The globe's camera state, kept outside React so pointer handlers and the
// render loop can share it without re-rendering anything.
//
// The camera never moves sideways: it sits on +z looking at the origin and the
// globe turns under it (yaw around the poles, then pitch), which keeps north up
// at all times. Zoom is the camera's distance as a multiple of a base distance
// that fits the globe to the stage.

import { angleDelta, clamp } from "../../three/damp";

export const PITCH_LIMIT = 1.22; // about 70°, so the poles never flip over
export const ZOOM_MIN = 0.42;
export const ZOOM_MAX = 1.45;
const D = Math.PI / 180;

export interface Rig {
  yaw: number;
  pitch: number;
  /** current zoom multiplier (1 = fitted) */
  zoom: number;
  zoomTarget: number;
  /** angular velocity in rad/s, used for drag inertia */
  vYaw: number;
  vPitch: number;
  /** smooth-damp velocities for flights: yaw, pitch, zoom */
  flyVel: Float32Array;
  fly: { yaw: number; pitch: number; zoom: number } | null;
  dragging: boolean;
  /** idle spin; turned off by the first interaction */
  spin: boolean;
  /** keep spinning even after interaction (nothing to look at yet) */
  spinAlways: boolean;
  lastInput: number;
  /** something on the globe animates on its own (arc dashes, the selection pulse) */
  continuous: boolean;
  /** keep rendering until this time (performance.now), for short-lived transitions */
  wakeUntil: number;
  /** request one more rendered frame; wired up by the scene */
  invalidate: () => void;
}

export const FOV = 30;
const TAN = Math.tan(((FOV / 2) * Math.PI) / 180);

/** Camera distance at zoom 1: the globe's radius is ~40% of the smaller usable side. */
export function baseDistance(width: number, height: number, shift: number): number {
  const usable = Math.max(160, Math.min(height * 0.96, width - shift * 2));
  return height / (2 * 0.4 * usable * TAN);
}

/** Radians of turn per pixel of drag, so the surface under the pointer follows it. */
export function radiansPerPixel(rig: Rig, width: number, height: number, shift: number): number {
  const dist = baseDistance(width, height, shift) * rig.zoom;
  const pxPerUnit = height / (2 * Math.max(0.15, dist - 1) * TAN);
  return 1 / pxPerUnit;
}

export function wake(rig: Rig, ms: number): void {
  rig.wakeUntil = Math.max(rig.wakeUntil, performance.now() + ms);
  rig.invalidate();
}

export function createRig(): Rig {
  // start over the viewer's own side of the world, judged from their clock
  const tzLon = clamp((-new Date().getTimezoneOffset() / 60) * 15, -170, 170);
  return {
    yaw: -tzLon * D,
    pitch: 0.28,
    zoom: 1.28,
    zoomTarget: 1,
    vYaw: 0,
    vPitch: 0,
    flyVel: new Float32Array(3),
    fly: null,
    dragging: false,
    spin: true,
    spinAlways: false,
    lastInput: 0,
    continuous: false,
    wakeUntil: 0,
    invalidate: () => undefined,
  };
}

/** Yaw/pitch that bring a latitude/longitude to the centre of the view. */
export function facing(lat: number, lon: number): { yaw: number; pitch: number } {
  return { yaw: -lon * D, pitch: clamp(lat * D, -PITCH_LIMIT, PITCH_LIMIT) };
}

export function flyTo(rig: Rig, lat: number, lon: number, zoom = Math.min(rig.zoomTarget, 0.72), instant = false): void {
  const f = facing(lat, lon);
  const yaw = rig.yaw + angleDelta(rig.yaw, f.yaw);
  rig.vYaw = rig.vPitch = 0;
  rig.spin = rig.spinAlways;
  if (instant) {
    rig.yaw = yaw;
    rig.pitch = f.pitch;
    rig.zoom = rig.zoomTarget = zoom;
    rig.fly = null;
  } else {
    rig.flyVel.fill(0);
    rig.fly = { yaw, pitch: f.pitch, zoom };
    rig.zoomTarget = zoom;
  }
  rig.invalidate();
}

/** Someone is steering: stop the idle spin (an empty globe picks it up again after a pause). */
export function touch(rig: Rig): void {
  rig.lastInput = performance.now();
  rig.spin = false;
  rig.fly = null;
}

export function zoomBy(rig: Rig, factor: number): void {
  touch(rig);
  rig.zoomTarget = clamp(rig.zoomTarget * factor, ZOOM_MIN, ZOOM_MAX);
  rig.invalidate();
}
