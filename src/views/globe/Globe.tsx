// The globe view: every place in the case pinned on a dot-matrix earth, with
// arcs between places the case links together and a list of them on the left.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { Canvas } from "@react-three/fiber";
import { AnimatePresence, motion } from "motion/react";
import { ArrowCounterClockwise, Graph, MapPin, Minus, Plus } from "@phosphor-icons/react";
import { useApp } from "../../store/app";
import { Button, IconButton, Kbd } from "../../ui/controls";
import { clamp } from "../../three/damp";
import { GlobeScene } from "./GlobeScene";
import { PlacesPanel } from "./PlacesPanel";
import { buildArcs, buildPins, placesOf, seedCircle, type Pin } from "./places";
import { createRig, facing, FOV, flyTo, PITCH_LIMIT, radiansPerPixel, touch, wake, zoomBy, type Rig } from "./rig";

const PANEL_W = 296;
const PANEL_MIN_STAGE = 780;

function useSystemReducedMotion(): boolean {
  const [reduce, setReduce] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const on = () => setReduce(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduce;
}

/**
 * Where to look to see as many places as possible: the average direction of all
 * pins, or one of the pins themselves, whichever keeps the most of them on the
 * near side (within 70° of the centre), preferring the tighter fit on a tie.
 */
function bestView(pins: Pin[]): { lat: number; lon: number } | null {
  if (!pins.length) return null;
  const D = Math.PI / 180;
  const dirs = pins.map((p) => {
    const cl = Math.cos(p.lat * D);
    return [cl * Math.sin(p.lon * D), Math.sin(p.lat * D), cl * Math.cos(p.lon * D)] as const;
  });
  const candidates: (readonly [number, number, number])[] = [...dirs];
  const sum = dirs.reduce<[number, number, number]>((a, d) => [a[0] + d[0], a[1] + d[1], a[2] + d[2]], [0, 0, 0]);
  const len = Math.hypot(...sum);
  if (len > 1e-6) candidates.unshift([sum[0] / len, sum[1] / len, sum[2] / len]);
  const near = Math.cos(70 * D);
  let best = candidates[0];
  let bestScore = -Infinity;
  for (const c of candidates) {
    let seen = 0;
    let spread = 0;
    for (const d of dirs) {
      const dot = c[0] * d[0] + c[1] * d[1] + c[2] * d[2];
      if (dot >= near) seen++;
      spread += dot;
    }
    const score = seen * 1000 + spread;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return { lat: Math.asin(Math.max(-1, Math.min(1, best[1]))) / D, lon: Math.atan2(best[0], best[2]) / D };
}

export default function Globe() {
  const doc = useApp((s) => s.doc);
  const selectedId = useApp((s) => s.selectedId);
  const select = useApp((s) => s.select);
  const setView = useApp((s) => s.setView);
  const reducePref = useApp((s) => s.prefs.reduceMotion);
  const reduceSystem = useSystemReducedMotion();
  const reduceMotion = reducePref || reduceSystem;

  const rigRef = useRef<Rig | null>(null);
  if (!rigRef.current) {
    rigRef.current = createRig();
    // the camera eases in from a little further out when it opens, unless motion is reduced
    if (reduceMotion) rigRef.current.zoom = 1;
  }
  const rig = rigRef.current;

  const places = useMemo(() => placesOf(doc), [doc]);
  const seedish = useMemo(() => seedCircle(doc), [doc]);
  const { pins, pinOf } = useMemo(() => buildPins(places, seedish), [places, seedish]);
  const arcs = useMemo(() => buildArcs(doc, pinOf), [doc, pinOf]);

  const wrap = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [interacted, setInteracted] = useState(false);
  const [overPin, setOverPin] = useState(false);
  const [grabbing, setGrabbing] = useState(false);
  const drag = useRef<{ id: number; x: number; y: number; t: number; moved: boolean } | null>(null);

  const empty = pins.length === 0;
  // a wide stage keeps the list docked beside the globe; a narrow one folds it
  // behind a button and lays it over the globe only while it is open
  const docked = size.w >= PANEL_MIN_STAGE;
  const [listOpen, setListOpen] = useState(false);
  const showPanel = !empty && (docked || listOpen);
  const shift = !empty && docked ? (PANEL_W + 20) / 2 : 0;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setSize({ w: entry.contentRect.width, h: entry.contentRect.height }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // nothing to look at yet: keep turning slowly, even after a drag
  useEffect(() => {
    rig.spinAlways = empty && !reduceMotion;
    if (rig.spinAlways) rig.spin = true;
    rig.invalidate();
  }, [rig, empty, reduceMotion]);

  // first frame: face the selection, or the middle of the case's places
  const orientedFor = useRef<string | null>(null);
  const openedAt = useRef(performance.now());
  const caseId = doc.id;
  useEffect(() => {
    // once per case: opening another case while the globe is up looks for its places again
    if (orientedFor.current === caseId || empty) return;
    orientedFor.current = caseId;
    const sel = selectedId ? pinOf.get(selectedId) : undefined;
    const c = sel ? { lat: sel.lat, lon: sel.lon } : bestView(pins);
    if (!c) return;
    // look from a little south-west of the middle, so arcs show their lift instead of running straight at the camera
    const at = sel ? c : { lat: c.lat - 9, lon: c.lon - 7 };
    const zoom = sel ? 0.78 : 1;
    // the first place of a live run arrives while the empty globe is on screen and turning: fly to it rather than jump
    if (performance.now() - openedAt.current > 600) {
      flyTo(rig, at.lat, at.lon, zoom, reduceMotion);
      return;
    }
    const r = facing(at.lat, at.lon);
    rig.yaw = r.yaw;
    rig.pitch = r.pitch;
    rig.spin = false;
    rig.zoomTarget = zoom;
    rig.invalidate();
  }, [caseId, empty, pins, pinOf, selectedId, rig, reduceMotion]);

  // a selection made anywhere else in the app flies the globe to it
  const lastSel = useRef(selectedId);
  useEffect(() => {
    if (lastSel.current === selectedId) return;
    lastSel.current = selectedId;
    const pin = selectedId ? pinOf.get(selectedId) : undefined;
    if (pin) flyTo(rig, pin.lat, pin.lon, Math.min(rig.zoomTarget, 0.78), reduceMotion);
  }, [selectedId, pinOf, rig, reduceMotion]);

  const markInteracted = useCallback(() => setInteracted(true), []);

  // a hovered pin can vanish under the pointer (another case opened, a result removed)
  useEffect(() => {
    if (hoverKey && !pins.some((p) => p.key === hoverKey)) {
      setHoverKey(null);
      setHoverId(null);
      setOverPin(false);
    }
  }, [pins, hoverKey]);

  const onHoverPin = useCallback(
    (key: string | null) => {
      setHoverKey(key);
      setOverPin(!!key);
      if (!key) setHoverId(null);
      rig.invalidate();
    },
    [rig]
  );

  const lastPick = useRef({ key: "", t: 0 });
  const onPickPin = useCallback(
    (pin: Pin) => {
      // the second click of a double-click is not a request to step to the next result
      const now = performance.now();
      const repeat = lastPick.current.key === pin.key && now - lastPick.current.t < 350;
      lastPick.current = { key: pin.key, t: now };
      if (repeat) return;
      const current = pin.members.findIndex((m) => m.id === useApp.getState().selectedId);
      // clicking a shared spot again steps through what is there
      const next = pin.members[(current + 1) % pin.members.length];
      // the pin is already under the pointer, so selecting it here does not move the globe
      lastSel.current = next.id;
      select(next.id);
      markInteracted();
    },
    [select, markInteracted]
  );

  const onFlyPin = useCallback(
    (pin: Pin) => {
      flyTo(rig, pin.lat, pin.lon, 0.62, reduceMotion);
      if (!pin.members.some((m) => m.id === useApp.getState().selectedId)) select(pin.members[0].id);
      markInteracted();
    },
    [rig, reduceMotion, select, markInteracted]
  );

  const onListHover = useCallback(
    (id: string | null) => {
      setHoverId(id);
      setHoverKey(id ? pinOf.get(id)?.key ?? null : null);
      wake(rig, 600);
    },
    [pinOf, rig]
  );

  const onListPick = useCallback(
    (id: string) => {
      const pin = pinOf.get(id);
      if (!pin) return;
      if (useApp.getState().selectedId === id) flyTo(rig, pin.lat, pin.lon, Math.min(rig.zoomTarget, 0.78), reduceMotion);
      else select(id);
      markInteracted();
      // folded away, the list covers half the globe: get it out of the way of the flight
      if (!docked) {
        setListOpen(false);
        setHoverId(null);
        setHoverKey(null);
      }
    },
    [pinOf, rig, reduceMotion, select, markInteracted, docked]
  );

  const resetView = useCallback(() => {
    const c = bestView(pins);
    if (c) flyTo(rig, c.lat, c.lon, 1, reduceMotion);
    else {
      touch(rig);
      rig.zoomTarget = 1;
      rig.spin = !reduceMotion;
      rig.invalidate();
    }
  }, [pins, rig, reduceMotion]);

  // wheel zoom needs a non-passive listener so the webview never pinch-zooms the page
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // over the list and the controls the wheel scrolls them, not the globe
      if (e.target instanceof Element && e.target.closest("[data-globe-ui]")) return;
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      zoomBy(rig, Math.exp(clamp(dy, -120, 120) * 0.0016));
      setInteracted(true);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [rig]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-globe-ui]")) return;
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
    touch(rig);
    rig.vYaw = rig.vPitch = 0;
    rig.invalidate();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < 3) return;
      // only capture once it is a real drag, so a plain click still reaches the pins
      d.moved = true;
      rig.dragging = true;
      e.currentTarget.setPointerCapture(e.pointerId);
      setInteracted(true);
      setGrabbing(true);
    }
    const now = performance.now();
    const dt = Math.max(1, now - d.t) / 1000;
    const k = radiansPerPixel(rig, size.w, size.h, shift);
    const dyaw = dx * k;
    const dpitch = dy * k;
    rig.yaw += dyaw;
    rig.pitch = clamp(rig.pitch + dpitch, -PITCH_LIMIT, PITCH_LIMIT);
    // smoothed release velocity, so a flick keeps turning and a slow drag stops dead
    rig.vYaw = rig.vYaw * 0.35 + (dyaw / dt) * 0.65;
    rig.vPitch = rig.vPitch * 0.35 + (dpitch / dt) * 0.65;
    d.x = e.clientX;
    d.y = e.clientY;
    d.t = now;
    rig.invalidate();
  };

  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved) return;
    rig.dragging = false;
    setGrabbing(false);
    if (performance.now() - d.t > 90 || reduceMotion) rig.vYaw = rig.vPitch = 0;
    rig.vYaw = clamp(rig.vYaw, -4, 4);
    rig.vPitch = clamp(rig.vPitch, -4, 4);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    rig.invalidate();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const step = 0.22;
    const nudge = (dyaw: number, dpitch: number) => {
      e.preventDefault();
      touch(rig);
      rig.flyVel.fill(0);
      rig.fly = { yaw: rig.yaw + dyaw, pitch: clamp(rig.pitch + dpitch, -PITCH_LIMIT, PITCH_LIMIT), zoom: rig.zoomTarget };
      rig.invalidate();
      setInteracted(true);
    };
    if (e.key === "ArrowLeft") nudge(step, 0);
    else if (e.key === "ArrowRight") nudge(-step, 0);
    else if (e.key === "ArrowUp") nudge(0, step);
    else if (e.key === "ArrowDown") nudge(0, -step);
    else if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomBy(rig, 0.8);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      zoomBy(rig, 1.25);
    } else if (e.key === "0" || e.key === "Home") {
      e.preventDefault();
      resetView();
    }
  };

  const cursor = grabbing ? "grabbing" : overPin ? "pointer" : "grab";

  return (
    <div
      ref={wrap}
      className="absolute inset-0 overflow-hidden rounded-panel outline-none focus-visible:shadow-[inset_0_0_0_1.5px_var(--mint-2)]"
      style={{ cursor }}
      tabIndex={0}
      role="application"
      aria-label="Globe of the places in this case. Drag or use the arrow keys to turn it, scroll or press plus and minus to zoom."
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onKeyDown={onKeyDown}
    >
      {/* a soft pool of light behind the globe, offset with it */}
      <div
        className="pointer-events-none absolute inset-0 transition-[background-position] duration-500 ease-out"
        style={{
          background: `radial-gradient(closest-side at calc(50% + ${shift}px) 50%, rgba(255,255,255,.035), transparent 78%)`,
        }}
      />
      <div className="dot-field pointer-events-none absolute inset-0 opacity-[.35] [mask-image:radial-gradient(ellipse_at_center,transparent_35%,#000_95%)]" />

      <Canvas
        flat
        dpr={[1, 2]}
        frameloop="demand"
        camera={{ fov: FOV, near: 0.05, far: 60, position: [0, 0, 6] }}
        gl={{ antialias: true, alpha: true, powerPreference: "high-performance" }}
        style={{ position: "absolute", inset: 0 }}
        onCreated={({ gl }) => gl.setClearColor(0x000000, 0)}
      >
        <GlobeScene
          rig={rig}
          pins={pins}
          arcs={arcs}
          selectedId={selectedId}
          hoverKey={hoverKey}
          shift={shift}
          safeLeft={showPanel ? PANEL_W + 20 : 0}
          reduceMotion={reduceMotion}
          onHover={onHoverPin}
          onPick={onPickPin}
          onFly={onFlyPin}
        />
      </Canvas>

      <AnimatePresence initial={false}>
        {showPanel ? (
          <div key="places" data-globe-ui>
            <PlacesPanel
              places={places}
              selectedId={selectedId}
              hoverId={hoverId}
              arcCount={arcs.length}
              onHover={onListHover}
              onPick={onListPick}
              onClose={docked ? undefined : () => setListOpen(false)}
            />
          </div>
        ) : (
          !empty && (
            <motion.div
              key="places-toggle"
              data-globe-ui
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.94, transition: { duration: 0.12 } }}
              transition={{ type: "spring", stiffness: 420, damping: 32 }}
              className="absolute left-3 top-3 z-30 origin-top-left"
            >
              <button
                type="button"
                onClick={() => setListOpen(true)}
                aria-expanded={false}
                className="flex h-9 items-center gap-2 rounded-tile pl-2.5 pr-3 text-body text-ink-2 transition-colors hover:text-ink floating"
              >
                <MapPin size={15} />
                Places in this case
                <span className="tabular-nums text-ink-3">{places.length}</span>
              </button>
            </motion.div>
          )
        )}
      </AnimatePresence>

      <div data-globe-ui className="absolute bottom-3.5 right-3.5 z-30 flex flex-col items-center gap-0.5 rounded-[14px] p-1 floating" role="toolbar" aria-label="Globe view" aria-orientation="vertical">
        <IconButton
          icon={Plus}
          label="Zoom in"
          hint="+"
          tipSide="left"
          size={30}
          onClick={() => {
            zoomBy(rig, 0.78);
            markInteracted();
          }}
        />
        <IconButton
          icon={Minus}
          label="Zoom out"
          hint="-"
          tipSide="left"
          size={30}
          onClick={() => {
            zoomBy(rig, 1.28);
            markInteracted();
          }}
        />
        <span className="my-1 h-px w-5 bg-wire" />
        <IconButton icon={ArrowCounterClockwise} label={empty ? "Reset the view" : "Show every place"} hint="0" tipSide="left" size={30} onClick={resetView} />
      </div>

      <AnimatePresence>
        {!interacted && !empty && (
          <motion.div
            data-globe-ui
            initial={{ opacity: 0, y: 6, x: "-50%" }}
            animate={{ opacity: 1, y: 0, x: "-50%", transition: { delay: 1.2, duration: 0.4 } }}
            exit={{ opacity: 0, y: 4, x: "-50%", transition: { duration: 0.2 } }}
            className="pointer-events-none absolute bottom-4 z-20 flex items-center gap-3 whitespace-nowrap text-small text-ink-3"
            style={{ left: ((docked ? PANEL_W + 12 : 0) + size.w - 64) / 2 }}
          >
            <span>Drag to turn</span>
            <span className="h-3 w-px bg-wire-hi" />
            <span>Scroll to zoom</span>
            <span className="h-3 w-px bg-wire-hi" />
            <span>Double-click a pin to fly to it</span>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {empty && (
          <motion.div
            data-globe-ui
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ type: "spring", stiffness: 300, damping: 30, delay: 0.35 }}
            className="absolute bottom-5 left-5 z-30 w-[340px] rounded-panel p-5 floating"
          >
            <h2 className="display-soft text-h3 text-ink">No places in this case yet</h2>
            <p className="mt-2 text-body text-ink-2">
              Places come from sources that report a position: IP address lookups, GPS tags in photos, locations on profiles and the region a phone number belongs to.
              They are pinned here as they come in.
            </p>
            <Button tone="plain" icon={Graph} className="mt-4" trailing={<Kbd className="ml-1">1</Kbd>} onClick={() => setView("board")}>
              Back to the board
            </Button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
