// The live scene beside the intro copy. One canvas for the whole intro: a pool
// of 3D tiles springs between per-step layouts (see layouts.ts), wired together
// with thin lines, with mint pulses running along the wires and joints marking
// leads that have not been followed yet.

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { FolderSimpleLock } from "@phosphor-icons/react";
import { TYPE_META } from "../lib/entity";
import { approach } from "../three/damp";
import { glowTexture, iconTexture } from "../three/textures";
import { jointMaterial, tileBodyMaterial, tileFaceMaterial, tileGeometries, TILE_COLORS, TILE_DEPTH } from "../three/tile";
import { CASE_TILE, layoutFor, N, TILE_KINDS, type Layout, type LayoutContext } from "./layouts";

export interface IntroSceneProps extends LayoutContext {
  step: number;
  reduceMotion: boolean;
}

export const IntroCanvas = memo(function IntroCanvas(props: IntroSceneProps) {
  return (
    <Canvas
      flat
      dpr={[1, 2]}
      camera={{ fov: 32, position: [0, 0, 13], near: 0.1, far: 60 }}
      gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
      style={{ position: "absolute", inset: 0 }}
      onCreated={({ gl }) => gl.setClearColor(0x000000, 0)}
      aria-hidden
    >
      <Lighting />
      <Constellation {...props} />
    </Canvas>
  );
});

function Lighting() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const env = pmrem.fromScene(room, 0.04).texture;
    scene.environment = env;
    return () => {
      scene.environment = null;
      env.dispose();
      pmrem.dispose();
      room.dispose();
    };
  }, [gl, scene]);
  return (
    <>
      <ambientLight intensity={0.25} />
      <directionalLight position={[-4, 6, 8]} intensity={0.9} />
    </>
  );
}

// ---------------------------------------------------------------- state

interface Sim {
  pos: Float32Array;
  vel: Float32Array;
  s: Float32Array;
  sVel: Float32Array;
  mint: Float32Array;
  red: Float32Array;
  dim: Float32Array;
  dashed: Float32Array;
  wire: Float32Array;
  lead: Float32Array;
  parent: Int16Array;
  /** targets currently being chased */
  tgt: Layout["tiles"];
  /** targets waiting for their delay */
  next: Layout["tiles"];
  activateAt: Float32Array;
  vault: number;
  vaultTarget: number;
  pulses: Layout["pulses"];
}

function createSim(initial: Layout): Sim {
  const sim: Sim = {
    pos: new Float32Array(N * 3),
    vel: new Float32Array(N * 3),
    s: new Float32Array(N),
    sVel: new Float32Array(N),
    mint: new Float32Array(N),
    red: new Float32Array(N),
    dim: new Float32Array(N),
    dashed: new Float32Array(N),
    wire: new Float32Array(N),
    lead: new Float32Array(N),
    parent: new Int16Array(N).fill(-1),
    tgt: initial.tiles.map((t) => ({ ...t, s: 0 })),
    next: initial.tiles,
    activateAt: new Float32Array(N),
    vault: 0,
    vaultTarget: initial.vault,
    pulses: initial.pulses,
  };
  // everything starts collapsed in the middle and blooms out on the first frames
  sim.dim.fill(1);
  return sim;
}

const PULSES = 16;

// ---------------------------------------------------------------- scene

function Constellation({ step, typed, typedDone, depth, agreed, reduceMotion }: IntroSceneProps) {
  const root = useRef<THREE.Group>(null);
  const viewport = useThree((s) => s.viewport);
  const size = useThree((s) => s.size);
  const clockRef = useThree((s) => s.clock);
  const ctx = useMemo<LayoutContext>(() => ({ typed, typedDone, depth, agreed }), [typed, typedDone, depth, agreed]);
  const [sim] = useState(() => createSim(layoutFor(step, ctx)));
  const pointer = useRef({ x: 0, y: 0, sx: 0, sy: 0 });

  // ------- tiles: built once, imperatively, and driven from the sim every frame
  const tiles = useMemo(() => {
    const { body, face } = tileGeometries();
    const glowMap = glowTexture();
    return TILE_KINDS.map((kind) => {
      const group = new THREE.Group();
      const bodyMat = tileBodyMaterial();
      const faceMat = tileFaceMaterial(iconTexture(kind === "case" ? FolderSimpleLock : TYPE_META[kind].icon));
      const glowMat = new THREE.MeshBasicMaterial({ map: glowMap, color: TILE_COLORS.mintDeep, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
      const bodyMesh = new THREE.Mesh(body, bodyMat);
      const faceMesh = new THREE.Mesh(face, faceMat);
      faceMesh.position.z = TILE_DEPTH / 2 + 0.002;
      faceMesh.scale.setScalar(0.985);
      const glowMesh = new THREE.Mesh(face, glowMat);
      glowMesh.position.z = -TILE_DEPTH;
      glowMesh.scale.setScalar(4.2);
      glowMesh.renderOrder = -1;
      group.add(glowMesh, bodyMesh, faceMesh);
      group.visible = false;
      return { group, bodyMat, faceMat, glowMat };
    });
  }, []);

  useEffect(
    () => () => {
      for (const t of tiles) {
        t.bodyMat.dispose();
        t.faceMat.dispose();
        t.glowMat.dispose();
      }
    },
    [tiles]
  );

  // ------- wires
  const wires = useMemo(() => {
    const g = new THREE.BufferGeometry();
    const pos = new THREE.BufferAttribute(new Float32Array(N * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
    const col = new THREE.BufferAttribute(new Float32Array(N * 2 * 4), 4).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("position", pos);
    g.setAttribute("color", col);
    const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });
    const lines = new THREE.LineSegments(g, mat);
    lines.frustumCulled = false;
    return { lines, pos, col, mat, g };
  }, []);

  // ------- pulses travelling along wires, and joints on unexpanded leads
  const plane = useMemo(() => new THREE.PlaneGeometry(1, 1), []);
  const pulseMesh = useMemo(() => {
    const m = new THREE.InstancedMesh(plane, new THREE.MeshBasicMaterial({ color: TILE_COLORS.mint, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }), PULSES);
    m.frustumCulled = false;
    return m;
  }, [plane]);
  const pulseState = useMemo(() => Array.from({ length: PULSES }, (_, i) => ({ wire: -1, t: (i / PULSES) * 1.3, speed: 0.45 + ((i * 7) % 5) * 0.08 })), []);
  const jointMesh = useMemo(() => {
    const m = new THREE.InstancedMesh(plane, jointMaterial(TILE_COLORS.mint), N);
    m.frustumCulled = false;
    return m;
  }, [plane]);

  // ------- the vault: a wire cube that closes around the saved case
  const vault = useMemo(() => {
    const edges = new THREE.EdgesGeometry(new THREE.BoxGeometry(2.7, 2.7, 2.7));
    const mat = new THREE.LineBasicMaterial({ color: new THREE.Color("#6a6a6a"), transparent: true, opacity: 0 });
    const outer = new THREE.LineSegments(edges, mat);
    const innerMat = new THREE.LineBasicMaterial({ color: TILE_COLORS.mintDeep, transparent: true, opacity: 0 });
    const inner = new THREE.LineSegments(edges, innerMat);
    inner.scale.setScalar(0.86);
    const group = new THREE.Group();
    group.add(outer, inner);
    return { group, mat, innerMat, edges };
  }, []);

  useEffect(
    () => () => {
      wires.g.dispose();
      wires.mat.dispose();
      (pulseMesh.material as THREE.Material).dispose();
      pulseMesh.dispose();
      (jointMesh.material as THREE.Material).dispose();
      jointMesh.dispose();
      plane.dispose();
      vault.edges.dispose();
      vault.mat.dispose();
      vault.innerMat.dispose();
    },
    [wires, pulseMesh, jointMesh, plane, vault]
  );

  // ------- new layout whenever the step or its inputs change
  useLayoutEffect(() => {
    const layout = layoutFor(step, ctx);
    const now = clockRef.getElapsedTime();
    for (let i = 0; i < N; i++) {
      sim.next[i] = layout.tiles[i];
      sim.activateAt[i] = now + (reduceMotion ? 0 : layout.tiles[i].delay);
    }
    sim.vaultTarget = layout.vault;
    sim.pulses = layout.pulses;
  }, [step, ctx, sim, clockRef, reduceMotion]);

  // ------- parallax follows the pointer anywhere on the window
  useEffect(() => {
    const move = (e: PointerEvent) => {
      pointer.current.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointer.current.y = (e.clientY / window.innerHeight) * 2 - 1;
    };
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, []);

  const tmp = useMemo(() => ({ m: new THREE.Matrix4(), q: new THREE.Quaternion(), v: new THREE.Vector3(), s: new THREE.Vector3(), c: new THREE.Color(), camQ: new THREE.Quaternion() }), []);

  useFrame((state, delta) => {
    const dt = Math.min(delta, 1 / 24);
    const now = state.clock.elapsedTime;
    const g = root.current;
    if (!g) return;

    // frame the scene on the right of the copy; narrow windows get it centred and smaller
    const wide = size.width >= 980;
    const fit = Math.min(1, viewport.height / 9.6, (viewport.width * (wide ? 0.6 : 0.95)) / 12.5);
    g.position.x = wide ? viewport.width * 0.2 : 0;
    g.scale.setScalar(fit);

    const p = pointer.current;
    p.sx = approach(p.sx, reduceMotion ? 0 : p.x, 2.2, dt);
    p.sy = approach(p.sy, reduceMotion ? 0 : p.y, 2.2, dt);
    g.rotation.y = -0.16 + p.sx * 0.2 + (reduceMotion ? 0 : Math.sin(now * 0.13) * 0.05);
    g.rotation.x = 0.06 + p.sy * 0.12;

    // activate delayed targets; tiles appearing as results start inside their parent
    for (let i = 0; i < N; i++) {
      if (sim.next[i] !== sim.tgt[i] && now >= sim.activateAt[i]) {
        const t = sim.next[i];
        const wasHidden = sim.s[i] < 0.02 && sim.tgt[i].s === 0;
        if (t.spawn && wasHidden && t.parent >= 0 && t.s > 0) {
          sim.pos[i * 3] = sim.pos[t.parent * 3];
          sim.pos[i * 3 + 1] = sim.pos[t.parent * 3 + 1];
          sim.pos[i * 3 + 2] = sim.pos[t.parent * 3 + 2] - 0.05;
          sim.vel[i * 3] = sim.vel[i * 3 + 1] = sim.vel[i * 3 + 2] = 0;
        }
        sim.tgt[i] = t;
        sim.parent[i] = t.parent;
      }
    }

    // integrate
    const k = reduceMotion ? 400 : 70;
    const c = reduceMotion ? 40 : 12.5;
    for (let i = 0; i < N; i++) {
      const t = sim.tgt[i];
      for (let a = 0; a < 3; a++) {
        const j = i * 3 + a;
        const target = a === 0 ? t.x : a === 1 ? t.y : t.z;
        sim.vel[j] += (k * (target - sim.pos[j]) - c * sim.vel[j]) * dt;
        sim.pos[j] += sim.vel[j] * dt;
      }
      sim.sVel[i] += ((reduceMotion ? 400 : 150) * (t.s - sim.s[i]) - (reduceMotion ? 40 : 14) * sim.sVel[i]) * dt;
      sim.s[i] = Math.max(0, sim.s[i] + sim.sVel[i] * dt);
      sim.mint[i] = approach(sim.mint[i], t.mint, 5, dt);
      sim.red[i] = approach(sim.red[i], t.red, 5, dt);
      sim.dim[i] = approach(sim.dim[i], t.dim, 4, dt);
      sim.dashed[i] = t.dashed;
      sim.wire[i] = approach(sim.wire[i], t.wire, 3.2, dt);
      sim.lead[i] = approach(sim.lead[i], t.lead, 4, dt);
    }
    sim.vault = approach(sim.vault, sim.vaultTarget, 3, dt);

    // tiles
    for (let i = 0; i < N; i++) {
      const tile = tiles[i];
      const sc = sim.s[i];
      tile.group.visible = sc > 0.01;
      if (!tile.group.visible) continue;
      const x = sim.pos[i * 3];
      const y = sim.pos[i * 3 + 1];
      const z = sim.pos[i * 3 + 2];
      const bob = reduceMotion ? 0 : Math.sin(now * 0.7 + i * 1.7) * 0.06;
      tile.group.position.set(x, y + bob, z);
      tile.group.scale.setScalar(sc);
      // turn each tile slightly toward the middle so the slabs read as solid
      tile.group.rotation.set(y * 0.05 + (reduceMotion ? 0 : Math.sin(now * 0.5 + i) * 0.04), -x * 0.06, 0);

      const mint = sim.mint[i];
      const red = sim.red[i];
      const dim = sim.dim[i];
      tile.bodyMat.opacity = dim;
      tile.bodyMat.emissive.copy(TILE_COLORS.mintDeep).multiplyScalar(mint * 0.42);
      tile.bodyMat.emissive.lerp(tmp.c.copy(TILE_COLORS.alarm).multiplyScalar(0.3), red);
      const u = tile.faceMat.uniforms;
      (u.uInk.value as THREE.Color).copy(TILE_COLORS.ink).lerp(TILE_COLORS.mint, mint).lerp(TILE_COLORS.alarm, red);
      (u.uEdge.value as THREE.Color).copy(TILE_COLORS.edge).lerp(TILE_COLORS.mint, mint * 0.85).lerp(TILE_COLORS.alarm, red * 0.8);
      u.uDashed.value = sim.dashed[i];
      u.uOpacity.value = dim;
      tile.glowMat.opacity = (mint * 0.75 + red * 0.55) * dim;
      tile.glowMat.color.copy(TILE_COLORS.mintDeep).lerp(TILE_COLORS.alarm, red);
    }

    // wires: child to parent, fading with both ends
    const wp = wires.pos.array as Float32Array;
    const wc = wires.col.array as Float32Array;
    for (let i = 0; i < N; i++) {
      const par = sim.parent[i];
      const base = i * 6;
      const cb = i * 8;
      if (par < 0) {
        for (let q = 0; q < 8; q++) wc[cb + q] = 0;
        continue;
      }
      for (let a = 0; a < 3; a++) {
        wp[base + a] = sim.pos[i * 3 + a];
        wp[base + 3 + a] = sim.pos[par * 3 + a];
      }
      const vis = Math.min(1, sim.s[i] * 1.6) * Math.min(1, sim.s[par] * 1.6) * sim.wire[i] * Math.min(sim.dim[i], sim.dim[par]);
      const lit = Math.min(sim.mint[i], sim.mint[par]);
      const red = Math.max(sim.red[i], 0);
      tmp.c.setRGB(0.24, 0.24, 0.24).lerp(TILE_COLORS.mint, lit * 0.8).lerp(TILE_COLORS.alarm, red * 0.6);
      for (let off = 0; off <= 4; off += 4) {
        wc[cb + off] = tmp.c.r;
        wc[cb + off + 1] = tmp.c.g;
        wc[cb + off + 2] = tmp.c.b;
        wc[cb + off + 3] = vis * 0.85;
      }
    }
    wires.pos.needsUpdate = true;
    wires.col.needsUpdate = true;

    // pulses: billboarded squares, so undo the group's rotation before facing the camera
    g.getWorldQuaternion(tmp.camQ).invert().multiply(state.camera.quaternion);
    for (let k2 = 0; k2 < PULSES; k2++) {
      const ps = pulseState[k2];
      ps.t += dt * ps.speed;
      if (ps.t >= 1 || ps.wire < 0) {
        ps.t %= 1;
        // pick a wire that is actually showing
        let pick = -1;
        for (let tries = 0; tries < 8; tries++) {
          const cand = 1 + Math.floor(Math.random() * (N - 1));
          if (sim.parent[cand] >= 0 && sim.wire[cand] > 0.6 && sim.s[cand] > 0.3) {
            pick = cand;
            break;
          }
        }
        ps.wire = pick;
      }
      let scale = 0;
      if (ps.wire >= 0 && sim.pulses !== "none" && !reduceMotion) {
        const i = ps.wire;
        const par = sim.parent[i];
        if (par >= 0) {
          const f = sim.pulses === "in" ? ps.t : 1 - ps.t;
          tmp.v.set(
            sim.pos[i * 3] + (sim.pos[par * 3] - sim.pos[i * 3]) * f,
            sim.pos[i * 3 + 1] + (sim.pos[par * 3 + 1] - sim.pos[i * 3 + 1]) * f,
            sim.pos[i * 3 + 2] + (sim.pos[par * 3 + 2] - sim.pos[i * 3 + 2]) * f
          );
          scale = 0.13 * Math.sin(Math.PI * ps.t) * Math.min(1, sim.wire[i]);
        }
      }
      tmp.m.compose(scale > 0 ? tmp.v : tmp.v.set(0, 0, -50), tmp.camQ, tmp.s.setScalar(Math.max(scale, 0.0001)));
      pulseMesh.setMatrixAt(k2, tmp.m);
    }
    pulseMesh.instanceMatrix.needsUpdate = true;

    // joints on the outer side of unexpanded leads
    for (let i = 0; i < N; i++) {
      const par = sim.parent[i];
      const l = sim.lead[i] * Math.min(1, sim.s[i]);
      if (l < 0.02 || par < 0) {
        tmp.m.makeScale(0, 0, 0);
        jointMesh.setMatrixAt(i, tmp.m);
        continue;
      }
      const dx = sim.pos[i * 3] - sim.pos[par * 3];
      const dy = sim.pos[i * 3 + 1] - sim.pos[par * 3 + 1];
      const len = Math.hypot(dx, dy) || 1;
      const off = 0.62 * sim.s[i] + 0.16;
      tmp.v.set(sim.pos[i * 3] + (dx / len) * off, sim.pos[i * 3 + 1] + (dy / len) * off, sim.pos[i * 3 + 2] + 0.02);
      const breathe = reduceMotion ? 1 : 1 + Math.sin(now * 2.4 + i) * 0.08;
      tmp.m.compose(tmp.v, tmp.q.identity(), tmp.s.setScalar(0.2 * l * breathe));
      jointMesh.setMatrixAt(i, tmp.m);
    }
    jointMesh.instanceMatrix.needsUpdate = true;

    // vault
    const v = sim.vault;
    vault.group.visible = v > 0.01;
    vault.group.scale.setScalar(0.6 + 0.4 * v);
    vault.group.position.set(0, 0, 0.1);
    if (!reduceMotion) {
      vault.group.rotation.y += dt * 0.22;
      vault.group.rotation.x = 0.42 + Math.sin(now * 0.3) * 0.06;
    } else vault.group.rotation.set(0.42, 0.6, 0);
    vault.mat.opacity = v * 0.75;
    vault.innerMat.opacity = v * 0.35 * (0.4 + sim.mint[CASE_TILE] * 0.6);
  });

  return (
    <group ref={root}>
      {tiles.map((t, i) => (
        <primitive key={i} object={t.group} />
      ))}
      <primitive object={wires.lines} />
      <primitive object={pulseMesh} />
      <primitive object={jointMesh} />
      <primitive object={vault.group} />
    </group>
  );
}
