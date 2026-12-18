// The privacy scene: the app's 3D tiles laid flat on a dot field, showing what
// runs on this computer and what leaves it. Everything on screen is a pure
// function of the scroll progress p (0 to 1), so scrolling back reverses it
// exactly. It renders only when something changes.

import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { Cpu, DiscordLogo, EnvelopeSimple, IdentificationCard, Path, Phone } from "@phosphor-icons/react";
import { TILE_DEPTH, tileBodyMaterial, tileFaceMaterial, tileGeometries } from "@app/three/tile";
import { glowTexture, iconTexture } from "@app/three/textures";
import { MATRIX_ROWS, type InputType } from "../data/sources";
import { clamp01, smoothstep } from "../lib/motion";
import { blankFace, iconFace, shadowTexture, textFace, windowFace } from "./faces";
import { typeInfo } from "../data/types";

export type LabelId = "window" | "engine" | "offline" | "route" | "hops" | "online" | "boundary" | "update";
export interface LabelPos {
  x: number;
  y: number;
  on: boolean;
  /** where the text sits from its anchor */
  place: "above" | "below" | "at";
  /** "end": the text ends at the anchor instead of starting there */
  align?: "end";
}
export interface ArchHandle {
  setProgress(p: number): void;
  setRoute(route: "direct" | "tor", instant: boolean): void;
  /** degrees added to the camera's direction: the pointer's lean and a drag */
  setOrbit(azimuth: number, elevation: number): void;
  /** on screen in a visible tab: it renders only then, and step 3's packets run only then */
  setLive(live: boolean): void;
  resize(): void;
  dispose(): void;
}

const MINT = new THREE.Color("#c5fdda");
const WIRE = new THREE.Color("#5a5a5a");
const GREY = new THREE.Color("#6e6e6e");
const GROUND = new THREE.Color("#0e0e0e");
const SLAB = new THREE.Color("#2a2a2a");
const EDGE = new THREE.Color("#5a5a5a");
const ICON = new THREE.Color("#c4c4c4");
/** the faint mark on an online source's face: the kind of input it answers for */
const MARK = new THREE.Color("#2e2e2e");
const THICK = 1.2;
const LIFT = (TILE_DEPTH * THICK) / 2;

const ss = smoothstep;
const lin = (a: number, b: number, v: number) => clamp01((v - a) / (b - a));
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

type Faded = { setOpacity(o: number): void };

/** Gives the main thread back between the phases of building the scene. */
const pause = (): Promise<void> => {
  const s = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return s?.yield ? s.yield() : new Promise((r) => setTimeout(r, 0));
};

/**
 * Builds the scene in short phases, yielding between them, so building it never
 * holds up a scroll. Resolves to null if `signal` aborts on the way.
 */
export async function mount(
  canvas: HTMLCanvasElement,
  { onLabels, signal }: { onLabels: (l: Record<LabelId, LabelPos>) => void; signal: AbortSignal },
): Promise<ArchHandle | null> {
  // everything this scene creates, so dispose can free it; the app's shared tile geometry and icon textures stay
  const owned: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(x: T): T => {
    owned.push(x);
    return x;
  };
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  const drop = () => {
    owned.forEach((x) => x.dispose());
    renderer.dispose();
    renderer.forceContextLoss();
    return null;
  };
  /** yields, and says whether to stop */
  const gone = async () => {
    await pause();
    return signal.aborted;
  };
  if (await gone()) return drop();

  const scene = new THREE.Scene();
  const pmrem = own(new THREE.PMREMGenerator(renderer));
  const room = new RoomEnvironment();
  const env = own(pmrem.fromScene(room, 0.04));
  room.dispose();
  scene.environment = env.texture;
  scene.add(new THREE.AmbientLight(0xffffff, 0.5));
  const sun = new THREE.DirectionalLight(0xffffff, 1.35);
  sun.position.set(-4, 9, 6);
  scene.add(sun);
  if (await gone()) return drop();

  let frame = 0;
  let live = true;
  /** false until the scene is whole: a texture that arrives early waits for it */
  let built = false;
  // off screen, or not built yet, nothing is drawn; coming back draws the current state
  const requestRender = () => {
    if (live && built && !frame) frame = requestAnimationFrame(render);
  };

  // ---------------------------------------------------------------- ground

  const ground = new THREE.Mesh(
    own(new THREE.PlaneGeometry(40, 24)),
    own(
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: { uColor: { value: new THREE.Color("#262626") }, uCenter: { value: new THREE.Vector2(0.6, 0) } },
        vertexShader: /* glsl */ `
          varying vec3 vWorld;
          void main() {
            vec4 w = modelMatrix * vec4(position, 1.0);
            vWorld = w.xyz;
            gl_Position = projectionMatrix * viewMatrix * w;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          uniform vec2 uCenter;
          varying vec3 vWorld;
          void main() {
            vec2 g = abs(fract(vWorld.xz / 0.5 + 0.5) - 0.5) * 0.5;
            float aa = fwidth(vWorld.x) * 0.8;
            float dotA = (1.0 - smoothstep(0.035 - aa, 0.035 + aa, g.x)) * (1.0 - smoothstep(0.035 - aa, 0.035 + aa, g.y));
            float fade = 1.0 - smoothstep(6.5, 10.0, length(vWorld.xz - uCenter));
            gl_FragColor = vec4(uColor, dotA * fade);
            #include <colorspace_fragment>
          }
        `,
      }),
    ),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.renderOrder = -2;
  scene.add(ground);

  // ---------------------------------------------------------------- slabs

  const shadowTex = own(shadowTexture());
  const blank = own(blankFace());

  function slab(w: number, d: number, face: THREE.Material, at: THREE.Vector3): THREE.Group & Faded {
    const group = new THREE.Group() as THREE.Group & Faded;
    const geo = w === d ? tileGeometries().body : own(new RoundedBoxGeometry(w, d, TILE_DEPTH, 4, 0.2));
    const bodyMat = own(tileBodyMaterial());
    // one step lighter than the app's tiles: these sit on the page's ground, not on a lit board
    bodyMat.color.set(SLAB);
    const body = new THREE.Mesh(geo, bodyMat);
    body.rotation.x = -Math.PI / 2;
    body.scale.set(w === d ? w : 1, w === d ? d : 1, THICK);
    const top = new THREE.Mesh(tileGeometries().face, face);
    top.rotation.x = -Math.PI / 2;
    top.scale.set(w, d, 1);
    top.position.y = LIFT + 0.004;
    const shadowMat = own(new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false }));
    const shadow = new THREE.Mesh(tileGeometries().face, shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.scale.set(w * 1.6, d * 1.6, 1);
    shadow.position.y = -at.y + 0.006;
    shadow.renderOrder = -1;
    group.add(shadow, body, top);
    group.position.copy(at);
    group.setOpacity = (o: number) => {
      group.visible = o > 0.004;
      bodyMat.opacity = o;
      shadowMat.opacity = o;
      if ("uniforms" in face && (face as THREE.ShaderMaterial).uniforms.uOpacity) (face as THREE.ShaderMaterial).uniforms.uOpacity.value = o;
      else face.opacity = o;
    };
    scene.add(group);
    return group;
  }

  const iconMat = (icon: Parameters<typeof iconTexture>[0]) => {
    const m = own(tileFaceMaterial(iconTexture(icon)));
    m.uniforms.uInk.value.copy(ICON);
    m.uniforms.uEdge.value.copy(EDGE);
    return m;
  };
  const plainMat = (dashed = false) => {
    const m = own(tileFaceMaterial(blank));
    m.uniforms.uDashed.value = dashed ? 1 : 0;
    m.uniforms.uEdge.value.copy(EDGE);
    return m;
  };
  const pictureMat = (map: THREE.Texture) => own(new THREE.MeshBasicMaterial({ map: own(map), transparent: true, depthWrite: false }));

  const base = import.meta.env.BASE_URL;
  const icon = slab(2.6, 2.6, pictureMat(iconFace(`${base}favicon.svg`, requestRender)), V(-2.4, 0.16, 0));
  const win = windowFace();
  const windowSlab = slab(2.8, 1.9, pictureMat(win.texture), V(-4.4, 0.16, 0));
  const engine = slab(1.9, 1.9, iconMat(Cpu), V(-0.9, 0.16, 0));
  const ip = textFace("127.0.0.1", requestRender);
  const ipMat = pictureMat(ip.texture);
  const ipPlane = new THREE.Mesh(tileGeometries().face, ipMat);
  ipPlane.rotation.x = -Math.PI / 2;
  ipPlane.scale.set(1.5, 1.5 / ip.aspect, 1);
  ipPlane.position.set(0, LIFT + 0.006, 0.64);
  engine.add(ipPlane);
  const engineFade = engine.setOpacity;
  engine.setOpacity = (o) => {
    engineFade(o);
    ipMat.opacity = o;
  };

  if (await gone()) return drop();

  const OFFLINE_X = [-2.25, -1.6, -0.95, -0.3];
  const offline = [Phone, DiscordLogo, EnvelopeSimple, IdentificationCard].map((I, i) => slab(0.55, 0.55, iconMat(I), V(OFFLINE_X[i], 0.16, -1.62)));

  const ROUTE_X = 1.7;
  const route = slab(1.2, 1.2, iconMat(Path), V(ROUTE_X, 0.16, 0));
  const PANEL_X = 5.15;
  const ONLINE: THREE.Vector3[] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 6; c++) ONLINE.push(V(PANEL_X + c * 0.56, 0.16, -1.0 + r * 1.0));
  const LIT = 8;
  // the 18 online sources in the matrix's order, each marked with the kind of input it answers for
  const ONLINE_KINDS = MATRIX_ROWS.filter((s) => s.network).map((s) => s.accepts[0] as InputType);
  const markMat = (kind: InputType, ink: THREE.Color, edge: THREE.Color) => {
    const m = own(tileFaceMaterial(iconTexture(typeInfo(kind).icon)));
    m.uniforms.uInk.value.copy(ink);
    m.uniforms.uEdge.value.copy(edge);
    return m;
  };
  if (await gone()) return drop();
  // one material per tile: each column fades in on its own; built a few at a time
  const online: (THREE.Group & Faded)[] = [];
  for (let i = 0; i < ONLINE.length; i++) {
    online.push(slab(0.5, 0.5, markMat(ONLINE_KINDS[i] ?? "domain", MARK, EDGE), ONLINE[i]));
    if (i % 3 === 2 && (await gone())) return drop();
  }
  const litFace = markMat(ONLINE_KINDS[LIT] ?? "domain", MINT, MINT);
  const litTile = new THREE.Mesh(tileGeometries().face, litFace);
  litTile.rotation.x = -Math.PI / 2;
  litTile.scale.set(0.5, 0.5, 1);
  litTile.position.copy(ONLINE[LIT]).setY(0.16 + LIFT + 0.008);
  scene.add(litTile);
  const litGlow = new THREE.Sprite(own(new THREE.SpriteMaterial({ map: glowTexture(), color: MINT, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })));
  litGlow.scale.set(1.6, 1.6, 1);
  litGlow.position.copy(ONLINE[LIT]).setY(0.5);
  scene.add(litGlow);

  // three relays on the way out, well clear of the sources so they never read as more of them
  const HOPS = [V(2.75, 0.16, 0.5), V(3.35, 0.16, -0.5), V(3.95, 0.16, 0.45)];
  const hops = HOPS.map((at) => slab(0.42, 0.42, plainMat(), at));
  // GitHub's release list: the update check leaves through the engine and the route, like a lookup
  const UPDATE = V(ROUTE_X, 0.16, 2.25);
  const update = slab(0.5, 0.5, plainMat(true), UPDATE);

  if (await gone()) return drop();

  // ---------------------------------------------------------------- wires and joints

  function wire(color: THREE.Color, opacity = 1, dashed = false) {
    const geo = own(new THREE.BufferGeometry());
    const pos = new Float32Array(6);
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const mat = own(
      dashed
        ? new THREE.LineDashedMaterial({ color, dashSize: 0.12, gapSize: 0.1, transparent: true, opacity })
        : new THREE.LineBasicMaterial({ color, transparent: true, opacity }),
    );
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    scene.add(line);
    return {
      mat,
      /** draw from a toward b, t of the way */
      set(a: THREE.Vector3, b: THREE.Vector3, t: number, alpha = 1) {
        line.visible = t > 0.001 && alpha > 0.004;
        pos[0] = a.x;
        pos[1] = a.y;
        pos[2] = a.z;
        pos[3] = a.x + (b.x - a.x) * t;
        pos[4] = a.y + (b.y - a.y) * t;
        pos[5] = a.z + (b.z - a.z) * t;
        geo.attributes.position.needsUpdate = true;
        if (dashed) line.computeLineDistances();
        mat.opacity = opacity * alpha;
      },
    };
  }

  function joint(at: THREE.Vector3, size: number) {
    const fill = own(new THREE.MeshBasicMaterial({ color: GROUND, transparent: true }));
    const box = new THREE.Mesh(own(new THREE.BoxGeometry(size, size, size)), fill);
    const edges = own(new THREE.LineBasicMaterial({ color: WIRE, transparent: true }));
    const outline = new THREE.LineSegments(own(new THREE.EdgesGeometry(box.geometry)), edges);
    const glow = new THREE.Sprite(own(new THREE.SpriteMaterial({ map: glowTexture(), color: MINT, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })));
    glow.scale.set(0.7, 0.7, 1);
    const g = new THREE.Group();
    g.add(box, outline, glow);
    g.position.copy(at);
    scene.add(g);
    return {
      set(opacity: number, lit: number) {
        g.visible = opacity > 0.004;
        fill.color.copy(GROUND).lerp(MINT, lit);
        edges.color.copy(WIRE).lerp(MINT, lit);
        fill.opacity = opacity;
        edges.opacity = opacity;
        glow.material.opacity = opacity * lit * 0.8;
      },
    };
  }

  const Y = 0.03;
  const P = {
    window: V(-4.4, Y, 0),
    windowRight: V(-3.0, Y, 0),
    engineLeft: V(-1.85, Y, 0),
    engineRight: V(0.05, Y, 0),
    routeLeft: V(ROUTE_X - 0.6, Y, 0),
    routeRight: V(ROUTE_X + 0.6, Y, 0),
    routeFront: V(ROUTE_X, Y, 0.6),
    panelEdge: V(PANEL_X - 0.4, Y, 0),
    lit: V(ONLINE[LIT].x, Y, 0),
  };
  const wWindowEngine = wire(WIRE);
  const wEngineRoute = wire(WIRE);
  const wDirect = wire(WIRE);
  const wTor = [wire(WIRE), wire(WIRE), wire(WIRE), wire(WIRE)];
  const wOffline = OFFLINE_X.map(() => wire(WIRE));
  const wPanel = wire(WIRE);
  const wStop = wire(WIRE, 1, true);
  const wUpdate = wire(WIRE, 1, true);
  const token = joint(V(-0.9 + 0.95 - 0.16, 0.16 + LIFT + 0.12, -0.95 + 0.16), 0.16);
  const stopJoint = joint(V(0.6, 0.08, 1.3), 0.16);

  // the boundary of this computer: a dashed rounded rectangle, drawn as you scroll
  const boundaryPts: THREE.Vector3[] = [];
  {
    const [x0, x1, z0, z1, r] = [-6.2, 0.6, -2.4, 1.6, 0.35];
    const arc = (cx: number, cz: number, a0: number) => {
      for (let i = 0; i <= 8; i++) {
        const a = a0 + (i / 8) * (Math.PI / 2);
        boundaryPts.push(V(cx + Math.cos(a) * r, 0.006, cz + Math.sin(a) * r));
      }
    };
    arc(x0 + r, z0 + r, Math.PI);
    arc(x1 - r, z0 + r, -Math.PI / 2);
    arc(x1 - r, z1 - r, 0);
    arc(x0 + r, z1 - r, Math.PI / 2);
    boundaryPts.push(boundaryPts[0].clone());
  }
  const boundaryGeo = own(new THREE.BufferGeometry().setFromPoints(boundaryPts));
  const boundary = new THREE.Line(boundaryGeo, own(new THREE.LineDashedMaterial({ color: WIRE, dashSize: 0.12, gapSize: 0.1 })));
  boundary.computeLineDistances();
  scene.add(boundary);

  // ---------------------------------------------------------------- the packets

  // while step 3 shows, lookups keep leaving: three signals loop along the route
  const loops = [0, 0.6, 1.2].map(() => {
    const mat = own(new THREE.MeshBasicMaterial({ color: MINT, transparent: true }));
    const m = new THREE.Mesh(own(new THREE.BoxGeometry(0.14, 0.14, 0.14)), mat);
    const glow = new THREE.Sprite(own(new THREE.SpriteMaterial({ map: glowTexture(), color: MINT, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })));
    glow.scale.set(0.7, 0.7, 1);
    m.add(glow);
    m.visible = false;
    scene.add(m);
    return { m, mat, glow };
  });

  const packet = new THREE.Mesh(own(new THREE.BoxGeometry(0.18, 0.18, 0.18)), own(new THREE.MeshBasicMaterial({ color: MINT })));
  const packetGlow = new THREE.Sprite(own(new THREE.SpriteMaterial({ map: glowTexture(), color: MINT, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true })));
  packetGlow.scale.set(0.9, 0.9, 1);
  packet.add(packetGlow);
  scene.add(packet);
  const back = new THREE.Mesh(own(new THREE.BoxGeometry(0.16, 0.16, 0.16)), own(new THREE.MeshBasicMaterial({ color: GREY })));
  scene.add(back);
  // what came back, left on the window as data
  const seedX = -4.4 + (win.seed.u - 0.5) * 2.8;
  const seedZ = (win.seed.v - 0.5) * 1.9;
  const mark = new THREE.Mesh(own(new THREE.PlaneGeometry(0.16, 0.16)), own(new THREE.MeshBasicMaterial({ color: GREY, transparent: true, depthWrite: false })));
  mark.rotation.x = -Math.PI / 2;
  mark.position.set(seedX + 0.42, 0.16 + LIFT + 0.01, seedZ - 0.22);
  scene.add(mark);
  const litPath = Array.from({ length: 10 }, () => wire(MINT, 0.62));

  // ---------------------------------------------------------------- camera

  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  const target = V(0.9, 0, 0);
  // from the front right and well above, so the long row runs diagonally and the scene fills the frame
  const HOME = V(6, 7.2, 6.3);
  const AZ = Math.atan2(HOME.x, HOME.z);
  const EL = Math.atan2(HOME.y, Math.hypot(HOME.x, HOME.z));
  const DEG = Math.PI / 180;
  // Each step frames its part of the story from a slightly different side, as
  // offsets from that direction: [p, azimuth, elevation (degrees), zoom].
  const SHOTS: [number, number, number, number][] = [
    [0, -10, 4, 1.15],
    [0.25, -3, 0, 1],
    [0.5, 8, -3, 1],
    [0.75, 12, -5, 1.02],
    [1, 12, -5, 1.02],
  ];
  let orbitAz = 0;
  let orbitEl = 0;
  function aim() {
    let k = 0;
    while (k < SHOTS.length - 2 && p > SHOTS[k + 1][0]) k++;
    const [p0, a0, e0, z0] = SHOTS[k];
    const [p1, a1, e1, z1] = SHOTS[k + 1];
    const t = ss(p0, p1, p);
    const az = AZ + (a0 + (a1 - a0) * t + orbitAz) * DEG;
    const el = EL + (e0 + (e1 - e0) * t + orbitEl) * DEG;
    camera.position.set(target.x + 30 * Math.cos(el) * Math.sin(az), target.y + 30 * Math.sin(el), target.z + 30 * Math.cos(el) * Math.cos(az));
    camera.lookAt(target);
    camera.updateMatrixWorld();
    camera.zoom = z0 + (z1 - z0) * t;
    fit();
  }

  // what must fit on screen: every object, from the edge of this computer to the last source
  const BOUNDS = { x: [-6.3, 8.3], z: [-2.5, 2.6], y: [0, 0.5] };

  let w = 1;
  let h = 1;
  function size() {
    w = canvas.clientWidth || 1;
    h = canvas.clientHeight || 1;
    renderer.setSize(w, h, false);
  }
  /** the frustum that keeps everything in the frame, from where the camera is now */
  function fit() {
    const right = V(0, 0, 0).setFromMatrixColumn(camera.matrixWorld, 0);
    const up = V(0, 0, 0).setFromMatrixColumn(camera.matrixWorld, 1);
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const x of BOUNDS.x)
      for (const z of BOUNDS.z)
        for (const y of BOUNDS.y) {
          const rel = V(x, y, z).sub(target);
          const rx = rel.dot(right);
          const ry = rel.dot(up);
          x0 = Math.min(x0, rx);
          x1 = Math.max(x1, rx);
          y0 = Math.min(y0, ry);
          y1 = Math.max(y1, ry);
        }
    const aspect = w / h;
    // 92% of the width; vertically, room for a label above and below
    let halfW = (x1 - x0) / 2 / 0.92;
    let halfH = (y1 - y0) / 2 / 0.8;
    if (halfW / halfH < aspect) halfW = halfH * aspect;
    else halfH = halfW / aspect;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    camera.left = cx - halfW;
    camera.right = cx + halfW;
    camera.top = cy + halfH;
    camera.bottom = cy - halfH;
    camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- state

  let p = 0;
  let tor = 0;
  let torTarget = 0;
  let torFrom = 0;
  let torStart = 0;

  /** The way one lookup travels: window, engine, route, (Tor), the source. */
  function pathPoints(): THREE.Vector3[] {
    const hop = tor < 0.5 ? [] : HOPS.map((h) => V(h.x, Y, h.z));
    return [P.window, P.engineLeft, P.engineRight, P.routeLeft, P.routeRight, ...hop, P.panelEdge, P.lit];
  }

  /** A point a fraction f of the way along a polyline, by length. */
  function along(pts: THREE.Vector3[], f: number): THREE.Vector3 {
    const lens = pts.slice(1).map((q, i) => q.distanceTo(pts[i]));
    const total = lens.reduce((a, b) => a + b, 0);
    let d = clamp01(f) * total;
    for (let i = 0; i < lens.length; i++) {
      if (d <= lens[i] || i === lens.length - 1) return pts[i].clone().lerp(pts[i + 1], lens[i] ? Math.min(1, d / lens[i]) : 1);
      d -= lens[i];
    }
    return pts[pts.length - 1].clone();
  }

  function apply(now: number) {
    aim();
    // the install rises off the plane, then becomes the two programs
    const rise = ss(0, 0.06, p);
    icon.scale.set(0.7 + 0.3 * rise, 0.02 + 0.98 * rise, 0.7 + 0.3 * rise);
    icon.setOpacity(1 - ss(0.1, 0.14, p));
    const split = ss(0.12, 0.27, p);
    const bump = Math.sin(split * Math.PI) * 0.34;
    windowSlab.position.set(-2.4 + (-4.4 + 2.4) * split, 0.16 + bump, 0);
    engine.position.set(-2.4 + (-0.9 + 2.4) * split, 0.16 + bump, 0);
    const appear = ss(0.1, 0.16, p);
    windowSlab.setOpacity(appear);
    engine.setOpacity(appear);

    // this computer
    const drawn = lin(0.03, 0.12, p);
    boundary.geometry.setDrawRange(0, Math.floor(drawn * boundaryPts.length));
    boundary.visible = drawn > 0;
    offline.forEach((t, i) => {
      const k = ss(0.22 + i * 0.015, 0.27 + i * 0.015, p);
      t.position.y = -0.4 + 0.56 * k;
      t.setOpacity(k);
      wOffline[i].set(V(OFFLINE_X[i], Y, -1.34), V(OFFLINE_X[i], Y, -0.96), ss(0.26 + i * 0.015, 0.3 + i * 0.015, p));
    });
    wWindowEngine.set(P.windowRight, P.engineLeft, ss(0.24, 0.3, p));
    const tokenIn = ss(0.27, 0.3, p);
    const tokenLit = ss(0.55, 0.57, p);
    token.set(tokenIn, tokenLit);

    // the route and the sources
    const routeIn = ss(0.28, 0.36, p);
    route.position.y = -0.4 + 0.56 * routeIn;
    route.setOpacity(routeIn);
    online.forEach((t, i) => {
      const c = i % 6;
      const k = ss(0.3 + c * 0.01, 0.38 + c * 0.01, p);
      t.position.y = -0.4 + 0.56 * k;
      t.setOpacity(k);
    });
    const hopsIn = routeIn * tor;
    hops.forEach((h) => h.setOpacity(hopsIn));
    const wires = ss(0.38, 0.5, p);
    wEngineRoute.set(P.engineRight, P.routeLeft, wires);
    // a new route draws itself out over half a second; the old one fades
    const redraw = clamp01((now - torStart) / 500);
    wDirect.set(P.routeRight, P.panelEdge, wires * (torTarget === 0 ? redraw : 1), 1 - tor);
    const torPts = [P.routeRight, ...HOPS.map((h) => V(h.x, Y, h.z)), P.panelEdge];
    wTor.forEach((w, i) => w.set(torPts[i], torPts[i + 1], wires * (torTarget === 1 ? clamp01(redraw * 4 - i) : 1), tor));
    wPanel.set(P.panelEdge, P.lit, wires);

    // one lookup goes out and comes back as data
    const pts = pathPoints();
    const legs = [
      { a: 0.5, b: 0.56, from: 0, to: 1 },
      { a: 0.56, b: 0.66, from: 1, to: 4 },
      { a: 0.66, b: 0.72, from: 4, to: pts.length - 1 },
    ];
    let pos: THREE.Vector3 | null = null;
    for (const leg of legs) {
      if (p >= leg.a && p < leg.b) pos = along(pts.slice(leg.from, leg.to + 1), lin(leg.a, leg.b, p));
    }
    packet.visible = !!pos;
    if (pos) packet.position.copy(pos).setY(0.42);
    // the traversed wire turns mint behind the packet
    const reach = p < 0.5 ? 0 : p >= 0.72 ? 1 : legs.reduce((acc, leg) => acc + (lin(leg.a, leg.b, p) * (leg.to - leg.from)) / (pts.length - 1), 0);
    const fade = 1 - ss(0.8, 0.86, p);
    for (let i = 0; i < litPath.length; i++) {
      const seg = i < pts.length - 1 ? [pts[i], pts[i + 1]] : null;
      if (!seg) {
        litPath[i].set(P.window, P.window, 0);
        continue;
      }
      const segStart = i / (pts.length - 1);
      const segEnd = (i + 1) / (pts.length - 1);
      const t = clamp01((reach - segStart) / (segEnd - segStart));
      litPath[i].set(seg[0], seg[1], t, fade);
    }
    const lit = ss(0.72, 0.75, p) * (1 - ss(0.86, 0.9, p));
    litFace.uniforms.uOpacity.value = lit;
    litTile.visible = lit > 0.004;
    litGlow.visible = lit > 0.004;
    litGlow.material.opacity = lit * 0.7;
    const home = p >= 0.72 && p < 0.8 ? along([...pts].reverse(), lin(0.72, 0.8, p)) : null;
    back.visible = !!home;
    if (home) back.position.copy(home).setY(0.4);
    const landed = ss(0.79, 0.81, p);
    mark.visible = landed > 0.004;
    (mark.material as THREE.MeshBasicMaterial).opacity = landed;

    // the window stops at its own edge; even the update check is the engine's, by your route
    const stop = ss(0.82, 0.92, p);
    wStop.set(V(-3.6, Y, 1.3), V(0.6, Y, 1.3), stop);
    stopJoint.set(ss(0.9, 0.92, p), 0);
    const upd = ss(0.88, 0.96, p);
    wUpdate.set(P.routeFront, V(UPDATE.x, Y, UPDATE.z - 0.3), upd);
    update.setOpacity(upd);

    // step 3: lookups keep leaving by the route, one every 0.6s
    const looping = live && p >= 0.5 && p < 0.75;
    loops.forEach((l, i) => {
      l.m.visible = looping;
      if (!looping) return;
      const f = ((now / 1000 + i * 0.6) % 1.8) / 1.8;
      const a = Math.min(1, f / 0.12, (1 - f) / 0.14);
      l.mat.opacity = a;
      l.glow.material.opacity = a * 0.8;
      l.m.position.copy(along(pts, f)).setY(0.36);
    });
    return looping || redraw < 1;
  }

  // ---------------------------------------------------------------- labels

  // Each label shows while the part of the story it explains is on screen. It
  // hangs from the drawn outline of what it names (above or below it, from its
  // left edge), so a label never sits on its own slab.
  const within = (...ranges: [number, number][]) => ranges.some(([a, b]) => p >= a && p < b);
  type Footprint = { at: THREE.Vector3; w: number; d: number }[];
  const one = (g: THREE.Object3D, w: number, d: number): Footprint => [{ at: g.position, w, d }];
  type Anchor = { on: boolean; place: LabelPos["place"]; of?: Footprint; point?: THREE.Vector3; side?: "end"; align?: "end" };
  const ANCHORS: Record<LabelId, () => Anchor> = {
    window: () => ({ of: one(windowSlab, 2.8, 1.9), on: within([0.17, 0.5], [0.8, 1.01]), place: "below" }),
    engine: () => ({ of: one(engine, 1.9, 1.9), on: within([0.2, 0.57]), place: "below" }),
    offline: () => ({ of: offline.map((t) => ({ at: t.position, w: 0.55, d: 0.55 })), on: within([0.29, 0.5]), place: "above" }),
    // over the open ground to the right of the route, clear of the offline row
    route: () => ({ of: one(route, 1.2, 1.2), on: within([0.4, 0.8]), place: "above", side: "end" }),
    // to the left of the relays, clear of the sources
    hops: () => ({ of: hops.map((h) => ({ at: h.position, w: 0.42, d: 0.42 })), on: within([0.4, 0.8]) && tor > 0.5, place: "below", align: "end" }),
    online: () => ({ of: online.map((t) => ({ at: t.position, w: 0.5, d: 0.5 })), on: within([0.42, 0.8]), place: "above" }),
    boundary: () => ({ point: V(-6.0, 0, -2.4), on: p > 0.1, place: "at" }),
    update: () => ({ of: one(update, 0.5, 0.5), on: p > 0.95, place: "below" }),
  };

  const corner = V(0, 0, 0);
  /** The screen rectangle a set of slabs covers, in canvas pixels. */
  function outline(of: Footprint, w: number, h: number) {
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (const { at, w: sw, d } of of)
      for (const dx of [-sw / 2, sw / 2])
        for (const dz of [-d / 2, d / 2])
          for (const dy of [-LIFT, LIFT]) {
            corner.set(at.x + dx, at.y + dy, at.z + dz).project(camera);
            const x = ((corner.x + 1) / 2) * w;
            const y = ((1 - corner.y) / 2) * h;
            x0 = Math.min(x0, x);
            x1 = Math.max(x1, x);
            y0 = Math.min(y0, y);
            y1 = Math.max(y1, y);
          }
    return { x0, x1, y0, y1 };
  }

  function labels() {
    const out = {} as Record<LabelId, LabelPos>;
    for (const id of Object.keys(ANCHORS) as LabelId[]) {
      const { of, point, on, place, side, align } = ANCHORS[id]();
      if (point) {
        const v = point.clone().project(camera);
        out[id] = { x: ((v.x + 1) / 2) * w, y: ((1 - v.y) / 2) * h, on, place };
        continue;
      }
      const r = outline(of!, w, h);
      out[id] = { x: side === "end" ? r.x1 - 10 : r.x0 + 6, y: place === "above" ? r.y0 - 4 : r.y1 + 4, on, place, align };
    }
    onLabels(out);
  }

  // ---------------------------------------------------------------- render

  function render(now: number) {
    frame = 0;
    let again = false;
    if (tor !== torTarget) {
      const k = clamp01((now - torStart) / 200);
      tor = torFrom + (torTarget - torFrom) * k;
      again = k < 1;
    }
    if (apply(now)) again = true;
    renderer.render(scene, camera);
    labels();
    if (again) requestRender();
  }

  size();
  aim();
  // Compile the shaders one material at a time, yielding between them: where
  // the browser cannot compile in parallel, all at once is one long task.
  const firstOf = new Map<THREE.Material, THREE.Object3D>();
  scene.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (m && !Array.isArray(m) && !firstOf.has(m)) firstOf.set(m, o);
  });
  for (const o of firstOf.values()) {
    renderer.compile(o, camera, scene);
    if (await gone()) return drop();
  }
  built = true;
  requestRender();
  // icon textures are drawn a moment after they are asked for
  const settle = [60, 250, 700].map((ms) => window.setTimeout(requestRender, ms));

  return {
    setProgress(next) {
      if (next === p) return;
      p = next;
      requestRender();
    },
    setOrbit(az, el) {
      if (az === orbitAz && el === orbitEl) return;
      orbitAz = az;
      orbitEl = el;
      requestRender();
    },
    setLive(on) {
      live = on;
      // a frame on the way back in: whatever changed meanwhile, and step 3's packets start or stop on it
      requestRender();
    },
    setRoute(r, instant) {
      const goal = r === "tor" ? 1 : 0;
      if (instant) tor = torTarget = goal;
      else {
        torFrom = tor;
        torTarget = goal;
        torStart = performance.now();
      }
      requestRender();
    },
    resize() {
      size();
      requestRender();
    },
    dispose() {
      cancelAnimationFrame(frame);
      settle.forEach((t) => window.clearTimeout(t));
      owned.forEach((x) => x.dispose());
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
