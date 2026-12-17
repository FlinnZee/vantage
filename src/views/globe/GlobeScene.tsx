// Everything inside the globe's <Canvas>: the dot-matrix earth, pins, arcs and
// the loop that turns the globe. The canvas renders on demand; the driver keeps
// asking for frames only while something is actually moving.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { Billboard, Html } from "@react-three/drei";
import * as THREE from "three";
import { subscribeLand } from "../../three/land";
import { approach, clamp, smoothDamp } from "../../three/damp";
import { TypeTile, tileState } from "../../ui/entity-bits";
import { baseDistance, PITCH_LIMIT, type Rig } from "./rig";
import type { Arc, Pin } from "./places";
import { formatCoord, placeName } from "./places";
import { arcMaterial, atmosphereMaterial, COLORS, coreMaterial, landMaterial, pinHeadMaterial, pulseMaterial } from "./shaders";

const DEG = Math.PI / 180;
const SPIN_SPEED = 0.055; // rad/s, a turn about every two minutes

export function dirOf(lat: number, lon: number, out = new THREE.Vector3()): THREE.Vector3 {
  const cl = Math.cos(lat * DEG);
  return out.set(cl * Math.sin(lon * DEG), Math.sin(lat * DEG), cl * Math.cos(lon * DEG));
}

export interface GlobeSceneProps {
  rig: Rig;
  pins: Pin[];
  arcs: Arc[];
  selectedId: string | null;
  /** pin key highlighted from the list or by pointer */
  hoverKey: string | null;
  /** px the globe sits right of centre, to clear the places panel */
  shift: number;
  /** px from the left edge covered by the places panel; labels avoid it */
  safeLeft: number;
  reduceMotion: boolean;
  onHover: (key: string | null) => void;
  onPick: (pin: Pin) => void;
  onFly: (pin: Pin) => void;
}

export function GlobeScene(p: GlobeSceneProps) {
  const globe = useRef<THREE.Group>(null);
  const selectedPin = useMemo(() => p.pins.find((pin) => pin.members.some((m) => m.id === p.selectedId)) ?? null, [p.pins, p.selectedId]);
  const labelPin = useMemo(
    () => (p.hoverKey ? p.pins.find((pin) => pin.key === p.hoverKey) ?? null : selectedPin),
    [p.pins, p.hoverKey, selectedPin]
  );

  useEffect(() => {
    p.rig.continuous = !p.reduceMotion && (p.arcs.length > 0 || !!selectedPin);
    p.rig.invalidate();
  }, [p.rig, p.arcs.length, selectedPin, p.reduceMotion]);

  return (
    <>
      <Driver rig={p.rig} globe={globe} shift={p.shift} reduceMotion={p.reduceMotion} />
      <group ref={globe}>
        <Earth rig={p.rig} focus={selectedPin} />
        <Arcs arcs={p.arcs} selectedKey={selectedPin?.key ?? null} reduceMotion={p.reduceMotion} />
        {p.pins.map((pin) => (
          <PinMark
            key={pin.key}
            pin={pin}
            rig={p.rig}
            selected={pin === selectedPin}
            hovered={pin.key === p.hoverKey}
            reduceMotion={p.reduceMotion}
            onHover={p.onHover}
            onPick={p.onPick}
            onFly={p.onFly}
          />
        ))}
        {labelPin && <PinLabel key={labelPin.key} pin={labelPin} selectedId={p.selectedId} safeLeft={p.safeLeft} />}
      </group>
    </>
  );
}

// ---------------------------------------------------------------- driver

function Driver({ rig, globe, shift, reduceMotion }: { rig: Rig; globe: RefObject<THREE.Group | null>; shift: number; reduceMotion: boolean }) {
  const camera = useThree((s) => s.camera) as THREE.PerspectiveCamera;
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  const shiftNow = useRef(shift);
  const spinAmt = useRef(rig.spin ? 1 : 0);

  useLayoutEffect(() => {
    rig.invalidate = () => invalidate();
    return () => {
      rig.invalidate = () => undefined;
    };
  }, [rig, invalidate]);

  useEffect(() => {
    rig.invalidate();
  }, [rig, shift, size.width, size.height]);

  useEffect(
    () => () => {
      camera.clearViewOffset();
    },
    [camera]
  );

  useFrame((_, delta) => {
    const dt = Math.min(delta, 1 / 20);
    const now = performance.now();
    const g = globe.current;
    if (!g) return;

    if (rig.spinAlways && !rig.spin && !rig.dragging && now - rig.lastInput > 4000) rig.spin = true;
    spinAmt.current = approach(spinAmt.current, rig.spin && !reduceMotion ? 1 : 0, 2.5, dt);

    if (rig.fly) {
      const f = rig.fly;
      rig.yaw = smoothDamp(rig.yaw, f.yaw, rig.flyVel, 0, 0.42, dt);
      rig.pitch = smoothDamp(rig.pitch, f.pitch, rig.flyVel, 1, 0.42, dt);
      rig.zoom = smoothDamp(rig.zoom, f.zoom, rig.flyVel, 2, 0.5, dt);
      if (Math.abs(rig.yaw - f.yaw) < 1e-4 && Math.abs(rig.pitch - f.pitch) < 1e-4 && Math.abs(rig.zoom - f.zoom) < 1e-4) rig.fly = null;
    } else {
      if (!rig.dragging) {
        rig.yaw += rig.vYaw * dt;
        rig.pitch += rig.vPitch * dt;
        const decay = Math.exp(-dt * 3.4);
        rig.vYaw *= decay;
        rig.vPitch *= decay;
        if (Math.abs(rig.vYaw) < 1e-3) rig.vYaw = 0;
        if (Math.abs(rig.vPitch) < 1e-3) rig.vPitch = 0;
      }
      rig.yaw += SPIN_SPEED * spinAmt.current * dt;
      rig.zoom = smoothDamp(rig.zoom, rig.zoomTarget, rig.flyVel, 2, 0.28, dt);
    }
    rig.pitch = clamp(rig.pitch, -PITCH_LIMIT, PITCH_LIMIT);
    g.rotation.set(rig.pitch, rig.yaw, 0, "XYZ");

    shiftNow.current = approach(shiftNow.current, shift, 9, dt);
    const s = Math.round(shiftNow.current);
    const view = camera.view;
    if (!view || !view.enabled || view.offsetX !== -s || view.fullWidth !== size.width || view.fullHeight !== size.height) {
      camera.setViewOffset(size.width, size.height, -s, 0, size.width, size.height);
    }
    camera.position.set(0, 0, baseDistance(size.width, size.height, shiftNow.current) * rig.zoom);

    const moving =
      rig.dragging ||
      !!rig.fly ||
      spinAmt.current > 0.001 ||
      rig.vYaw !== 0 ||
      rig.vPitch !== 0 ||
      Math.abs(rig.zoom - rig.zoomTarget) > 1e-4 ||
      Math.abs(shiftNow.current - shift) > 0.5;
    if (moving || rig.continuous || now < rig.wakeUntil) invalidate();
  });

  return null;
}

// ---------------------------------------------------------------- earth

const Earth = memo(function Earth({ rig, focus }: { rig: Rig; focus: Pin | null }) {
  const clock = useThree((s) => s.clock);
  const land = useMemo(landMaterial, []);
  const core = useMemo(coreMaterial, []);
  const atmo = useMemo(atmosphereMaterial, []);
  const coreGeo = useMemo(() => new THREE.SphereGeometry(0.992, 96, 64), []);
  const atmoGeo = useMemo(() => new THREE.SphereGeometry(1.14, 96, 64), []);
  const geo = useMemo(() => {
    const plane = new THREE.PlaneGeometry(1, 1);
    const g = new THREE.InstancedBufferGeometry();
    g.index = plane.index;
    g.setAttribute("position", plane.getAttribute("position"));
    g.setAttribute("uv", plane.getAttribute("uv"));
    g.instanceCount = 0;
    return g;
  }, []);

  useEffect(() => {
    let born: THREE.InstancedBufferAttribute | null = null;
    let seen = 0;
    const unsub = subscribeLand((s) => {
      if (!born) {
        geo.setAttribute("aDir", new THREE.InstancedBufferAttribute(s.dirs, 3));
        geo.setAttribute("aShade", new THREE.InstancedBufferAttribute(s.shade, 1));
        born = new THREE.InstancedBufferAttribute(new Float32Array(s.dirs.length / 3), 1);
        geo.setAttribute("aBorn", born);
        // already built on an earlier visit: show it at once
        if (s.done) {
          born.array.fill(-10);
          seen = s.count;
          geo.instanceCount = s.count;
          rig.invalidate();
          return;
        }
      }
      if (s.count === seen) return;
      const t = clock.getElapsedTime();
      const arr = born.array as Float32Array;
      // dots switch on in a scattered order, like a display warming up
      for (let i = seen; i < s.count; i++) arr[i] = t + ((i * 0.6180339) % 1) * 0.8;
      for (const name of ["aDir", "aShade"] as const) {
        const a = geo.getAttribute(name) as THREE.InstancedBufferAttribute;
        a.addUpdateRange(seen * a.itemSize, (s.count - seen) * a.itemSize);
        a.needsUpdate = true;
      }
      born.addUpdateRange(seen, s.count - seen);
      born.needsUpdate = true;
      seen = s.count;
      geo.instanceCount = s.count;
      rig.wakeUntil = Math.max(rig.wakeUntil, performance.now() + 1900);
      rig.invalidate();
    });
    return unsub;
  }, [geo, clock, rig]);

  useEffect(
    () => () => {
      for (const d of [land, core, atmo, coreGeo, atmoGeo, geo]) d.dispose();
    },
    [land, core, atmo, coreGeo, atmoGeo, geo]
  );

  useEffect(() => {
    if (focus) dirOf(focus.lat, focus.lon, land.uniforms.uFocus.value as THREE.Vector3);
    rig.wakeUntil = Math.max(rig.wakeUntil, performance.now() + 700);
    rig.invalidate();
  }, [focus, land, rig]);

  useFrame((state, delta) => {
    land.uniforms.uTime.value = state.clock.elapsedTime;
    land.uniforms.uFocusAmt.value = approach(land.uniforms.uFocusAmt.value as number, focus ? 1 : 0, 5, Math.min(delta, 0.05));
  });

  return (
    <>
      <mesh geometry={coreGeo} material={core} renderOrder={0} onPointerOver={stop} onPointerMove={stop} onClick={stop} onDoubleClick={stop} />
      <mesh geometry={geo} material={land} frustumCulled={false} renderOrder={1} />
      <mesh geometry={atmoGeo} material={atmo} renderOrder={5} raycast={noRaycast} />
    </>
  );
});

// The core swallows pointer events so pins on the far side cannot be hovered through the planet.
function stop(e: ThreeEvent<PointerEvent | MouseEvent>) {
  e.stopPropagation();
}
function noRaycast() {
  return undefined;
}

// ---------------------------------------------------------------- arcs

const ARC_SEGMENTS = 72;

function depthOf(pin: Pin): number {
  return Math.min(...pin.members.map((m) => (m.seed ? -1 : m.depth ?? 9)));
}

const Arcs = memo(function Arcs({ arcs, selectedKey, reduceMotion }: { arcs: Arc[]; selectedKey: string | null; reduceMotion: boolean }) {
  const mat = useMemo(arcMaterial, []);
  const geo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const n = arcs.length * ARC_SEGMENTS * 2;
    const pos = new Float32Array(n * 3);
    const t = new Float32Array(n);
    const phase = new Float32Array(n);
    const lit = new Float32Array(n);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const p = new THREE.Vector3();
    let v = 0;
    arcs.forEach((arc, k) => {
      // dashes run from the place found first toward the one found from it
      const [from, to] = depthOf(arc.from) <= depthOf(arc.to) ? [arc.from, arc.to] : [arc.to, arc.from];
      dirOf(from.lat, from.lon, a);
      dirOf(to.lat, to.lon, b);
      const omega = Math.acos(clamp(a.dot(b), -1, 1));
      const sinO = Math.sin(omega);
      const lift = 0.05 + 0.22 * (omega / Math.PI);
      const ph = (k * 0.6180339) % 1;
      const on = selectedKey != null && (arc.from.key === selectedKey || arc.to.key === selectedKey) ? 1 : 0;
      const point = (u: number) => {
        if (sinO < 1e-4) p.copy(a);
        else p.copy(a).multiplyScalar(Math.sin((1 - u) * omega) / sinO).addScaledVector(b, Math.sin(u * omega) / sinO);
        return p.normalize().multiplyScalar(1.004 + lift * Math.sin(Math.PI * u));
      };
      for (let s = 0; s < ARC_SEGMENTS; s++) {
        for (const u of [s / ARC_SEGMENTS, (s + 1) / ARC_SEGMENTS]) {
          point(u).toArray(pos, v * 3);
          t[v] = u;
          phase[v] = ph;
          lit[v] = on;
          v++;
        }
      }
    });
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("aT", new THREE.BufferAttribute(t, 1));
    g.setAttribute("aPhase", new THREE.BufferAttribute(phase, 1));
    g.setAttribute("aLit", new THREE.BufferAttribute(lit, 1));
    return g;
  }, [arcs, selectedKey]);

  useEffect(() => () => geo.dispose(), [geo]);
  useEffect(() => () => mat.dispose(), [mat]);

  useFrame((state) => {
    mat.uniforms.uTime.value = state.clock.elapsedTime;
    mat.uniforms.uStill.value = reduceMotion ? 1 : 0;
  });

  const lines = useMemo(() => new THREE.LineSegments(geo, mat), [geo, mat]);
  if (!arcs.length) return null;
  return <primitive object={lines} renderOrder={2} raycast={noRaycast} />;
});

// ---------------------------------------------------------------- pins

const UP = new THREE.Vector3(0, 1, 0);
const stemGeo = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute([0, 0, 0, 0, 1, 0], 3));
const headGeo = new THREE.PlaneGeometry(1, 1);
const pulseGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
const HEAD = 0.085;

interface PinProps {
  pin: Pin;
  rig: Rig;
  selected: boolean;
  hovered: boolean;
  reduceMotion: boolean;
  onHover: (key: string | null) => void;
  onPick: (pin: Pin) => void;
  onFly: (pin: Pin) => void;
}

const PinMark = memo(function PinMark({ pin, rig, selected, hovered, reduceMotion, onHover, onPick, onFly }: PinProps) {
  const camera = useThree((s) => s.camera);
  const stem = useRef<THREE.Line>(null);
  const head = useRef<THREE.Group>(null);
  const pulse = useRef<THREE.Mesh>(null);
  const anim = useRef({ h: 0, s: 0, vel: new Float32Array(2) });

  const headMat = useMemo(pinHeadMaterial, []);
  const pulseMat = useMemo(pulseMaterial, []);
  const stemMat = useMemo(() => new THREE.LineBasicMaterial({ transparent: true, opacity: 0.7, depthWrite: false }), []);
  const stemLine = useMemo(() => new THREE.Line(stemGeo, stemMat), [stemMat]);

  const { position, quaternion } = useMemo(() => {
    const d = dirOf(pin.lat, pin.lon);
    return { position: d.clone(), quaternion: new THREE.Quaternion().setFromUnitVectors(UP, d) };
  }, [pin.lat, pin.lon]);

  const tone = selected ? "mint" : pin.tone === "alarm" ? "alarm" : pin.tone === "seed" ? "seed" : "grey";
  const color = tone === "mint" ? COLORS.mint : tone === "alarm" ? COLORS.alarm : tone === "seed" ? COLORS.mint2 : COLORS.grey;
  const mode = pin.precision === "exact" ? 0 : pin.precision === "city" ? 1 : 2;

  useEffect(() => {
    (headMat.uniforms.uColor.value as THREE.Color).copy(color);
    headMat.uniforms.uMode.value = mode;
    headMat.uniforms.uGlow.value = tone === "grey" ? 0 : tone === "seed" ? 0.5 : 1;
    stemMat.color.copy(color);
    stemMat.opacity = tone === "grey" ? 0.5 : 0.8;
    (pulseMat.uniforms.uColor.value as THREE.Color).copy(color);
    rig.wakeUntil = Math.max(rig.wakeUntil, performance.now() + 900);
    rig.invalidate();
  }, [color, mode, tone, headMat, stemMat, pulseMat, rig]);

  useEffect(
    () => () => {
      headMat.dispose();
      pulseMat.dispose();
      stemMat.dispose();
    },
    [headMat, pulseMat, stemMat]
  );

  useFrame((state, delta) => {
    const dt = Math.min(delta, 1 / 20);
    const a = anim.current;
    // keep marks a steady size on screen as the camera zooms
    const screen = clamp((camera.position.z - 1) / 3.6, 0.3, 1.25);
    const hTarget = (selected ? 0.17 : hovered ? 0.13 : pin.tone === "alarm" ? 0.1 : 0.075) * (0.55 + 0.45 * screen);
    const sTarget = (selected ? 1.25 : hovered ? 1.18 : 1) * screen;
    if (reduceMotion) {
      a.h = hTarget;
      a.s = sTarget;
    } else {
      // springy, so a pin that gets picked visibly stands up
      a.vel[0] += (260 * (hTarget - a.h) - 22 * a.vel[0]) * dt;
      a.h += a.vel[0] * dt;
      a.vel[1] += (300 * (sTarget - a.s) - 24 * a.vel[1]) * dt;
      a.s += a.vel[1] * dt;
    }
    stem.current?.scale.set(1, Math.max(0.001, a.h), 1);
    if (head.current) {
      head.current.position.set(0, a.h, 0);
      head.current.scale.setScalar(Math.max(0.001, a.s) * HEAD);
    }
    if (pulse.current) pulse.current.scale.setScalar(0.24 * screen);
    pulseMat.uniforms.uTime.value = state.clock.elapsedTime;
    pulseMat.uniforms.uStill.value = reduceMotion ? 1 : 0;
    pulseMat.uniforms.uOn.value = approach(pulseMat.uniforms.uOn.value as number, selected ? 1 : 0, 6, dt);
    if (Math.abs(a.vel[0]) > 1e-3 || Math.abs(a.vel[1]) > 1e-3) rig.invalidate();
  });

  return (
    <group position={position} quaternion={quaternion}>
      <primitive ref={stem} object={stemLine} renderOrder={3} raycast={noRaycast} />
      <mesh ref={pulse} geometry={pulseGeo} material={pulseMat} position={[0, 0.003, 0]} renderOrder={2} raycast={noRaycast} />
      <Billboard ref={head}>
        <mesh
          geometry={headGeo}
          material={headMat}
          renderOrder={4}
          onPointerOver={(e) => {
            e.stopPropagation();
            onHover(pin.key);
          }}
          onPointerOut={() => onHover(null)}
          onClick={(e) => {
            e.stopPropagation();
            if (e.delta > 4) return;
            onPick(pin);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onFly(pin);
          }}
        />
      </Billboard>
    </group>
  );
});

// ---------------------------------------------------------------- label

const LABEL_GAP = 18;
const LABEL_EDGE = 14;

const PinLabel = memo(function PinLabel({ pin, selectedId, safeLeft }: { pin: Pin; selectedId: string | null; safeLeft: number }) {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  const anchor = useRef<THREE.Group>(null);
  const box = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const cardW = useRef(0);
  const side = useRef<"right" | "left">("right");
  const world = useMemo(() => new THREE.Vector3(), []);
  const toCam = useMemo(() => new THREE.Vector3(), []);
  const ndc = useMemo(() => new THREE.Vector3(), []);
  const position = useMemo(() => dirOf(pin.lat, pin.lon).multiplyScalar(1.02), [pin.lat, pin.lon]);
  const lead = pin.members.find((m) => m.id === selectedId) ?? pin.members[0];

  // <Html> renders into its own root a little later, so the card is measured once it exists
  const watcher = useRef<ResizeObserver | null>(null);
  useEffect(() => () => watcher.current?.disconnect(), []);

  useFrame(() => {
    const g = anchor.current;
    const el = box.current;
    if (!g || !el) return;
    if (!watcher.current && card.current) {
      const c = card.current;
      cardW.current = c.offsetWidth;
      watcher.current = new ResizeObserver(() => {
        cardW.current = c.offsetWidth;
        invalidate();
      });
      watcher.current.observe(c);
    }
    g.getWorldPosition(world);
    // which side of the pin the label sits on: right unless that runs off the stage
    ndc.copy(world).project(camera);
    const x = ((ndc.x + 1) / 2) * size.width;
    const roomRight = size.width - LABEL_EDGE - (x + LABEL_GAP);
    const roomLeft = x - LABEL_GAP - Math.max(LABEL_EDGE, safeLeft);
    const want = roomRight < cardW.current && roomLeft > roomRight ? "left" : "right";
    if (want !== side.current) {
      side.current = want;
      el.style.transform = want === "left" ? `translate(calc(-100% - ${LABEL_GAP}px), -50%)` : `translate(${LABEL_GAP}px, -50%)`;
    }
    // hide the label while its pin is round the back of the globe
    toCam.copy(camera.position).sub(world).normalize();
    const facing = world.normalize().dot(toCam);
    const o = clamp((facing + 0.02) / 0.12, 0, 1);
    el.style.opacity = String(o);
    el.style.visibility = o < 0.02 ? "hidden" : "visible";
  });

  return (
    <group ref={anchor} position={position}>
      <Html zIndexRange={[20, 10]} pointerEvents="none" style={{ pointerEvents: "none" }}>
        <div ref={box} className="pointer-events-none transition-opacity duration-150" style={{ transform: `translate(${LABEL_GAP}px, -50%)` }}>
          <div ref={card} className="flex items-center gap-2.5 whitespace-nowrap rounded-card py-2 pl-2 pr-3 floating">
            <TypeTile type={lead.type} size={30} state={tileState(lead, lead.id === selectedId)} />
            <div className="min-w-0">
              <div className="max-w-[260px] truncate text-body text-ink">{placeName(lead) ?? lead.label}</div>
              <div className="ident text-micro text-ink-3">{formatCoord(pin.lat, pin.lon)}</div>
            </div>
            {pin.members.length > 1 && (
              <span className="ml-1 rounded-chip border border-wire-hi px-1.5 text-micro tabular-nums text-ink-2">{pin.members.length} here</span>
            )}
          </div>
        </div>
      </Html>
    </group>
  );
});
