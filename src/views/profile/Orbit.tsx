// The profile's centre piece: the target standing in two tilted rings.
// Outer ring = accounts, inner ring = identifiers (emails, handles, phones…).
// Every tile is a real result and selects it on click; the joints on the outer
// ring stand for accounts that did not fit as tiles.
//
// The rings are projected by hand rather than with CSS preserve-3d: we need the
// tiles behind the avatar to really go behind it, and doing the depth sort
// ourselves keeps that reliable in every webview. Drag sideways to spin it.

import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { motion, useReducedMotion } from "motion/react";
import type { Entity } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { TYPE_META, isAlarm } from "../../lib/entity";
import { TypeTile } from "../../ui/entity-bits";
import { platformGlyph } from "./platforms";
import { platformOf } from "./dossier";
import { usePicture } from "./bits";
import { isIdentifier } from "./EntityRow";
import { RemoteImg } from "../../ui/RemoteImg";

const TILT = 0.36; // vertical squash of the ring ellipse, cos of the viewing angle
const MAX_OUTER = 12;
const MAX_INNER = 6;
const OUTER_SPEED = (Math.PI * 2) / 120; // radians per second
const INNER_SPEED = -(Math.PI * 2) / 84;

interface Props {
  size: number;
  avatars: string[];
  centre: Entity | null;
  centreType: Entity["type"];
  accounts: Entity[];
  identities: Entity[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

type NodeState = "confirmed" | "alarm" | "selected" | "plain" | "faint";

function stateOf(e: Entity, selectedId: string | null): NodeState {
  if (e.id === selectedId) return "selected";
  if (isAlarm(e)) return "alarm";
  if (e.confidence === "confirmed") return "confirmed";
  if (e.confidence === "unverified") return "faint";
  return "plain";
}

const NODE_STYLE: Record<NodeState, string> = {
  selected: "border-mint bg-plate-top text-mint shadow-bloom",
  confirmed: "border-[rgba(197,253,218,.45)] bg-plate-hi text-mint",
  alarm: "border-[rgba(255,107,98,.6)] bg-[#221514] text-alarm",
  plain: "border-wire-hi bg-plate-hi text-ink-2",
  faint: "border-dashed border-wire-hi bg-plate text-ink-3",
};

interface Slot {
  id: string;
  ring: "outer" | "inner";
  base: number;
  kind: "tile" | "joint";
}

export const Orbit = memo(function Orbit({ size, avatars, centre, centreType, accounts, identities, selectedId, onSelect }: Props) {
  const systemReduce = useReducedMotion();
  const prefReduce = useApp((s) => s.prefs.reduceMotion);
  const reduce = !!systemReduce || prefReduce;
  const W = size;
  const H = Math.round(size * 0.86);
  const cx = W / 2;
  const cy = H * 0.6;
  const outerR = size * 0.44;
  const innerR = size * 0.25;
  const avatarSize = Math.round(size * 0.28);
  const [avatar, avatarFailed] = usePicture(avatars);
  const [hover, setHover] = useState<string | null>(null);
  const host = useRef<HTMLDivElement>(null);

  const { outer, spare, inner } = useMemo(
    () => ({ outer: accounts.slice(0, MAX_OUTER), spare: accounts.slice(MAX_OUTER, MAX_OUTER + 24), inner: identities.slice(0, MAX_INNER) }),
    [accounts, identities]
  );
  const byId = useMemo(() => new Map([...outer, ...spare, ...inner].map((e) => [e.id, e])), [outer, spare, inner]);

  const slots: Slot[] = useMemo(() => {
    const out: Slot[] = [];
    outer.forEach((e, i) => out.push({ id: e.id, ring: "outer", base: (i / Math.max(outer.length, 1)) * Math.PI * 2 + 0.3, kind: "tile" }));
    spare.forEach((e, i) =>
      out.push({ id: e.id, ring: "outer", base: ((i + 0.5) / Math.max(spare.length, 1)) * Math.PI * 2 + 0.3 + Math.PI / Math.max(outer.length, 1), kind: "joint" })
    );
    inner.forEach((e, i) => out.push({ id: e.id, ring: "inner", base: (i / Math.max(inner.length, 1)) * Math.PI * 2 + 1.2, kind: "tile" }));
    return out;
  }, [outer, spare, inner]);

  const nodeRefs = useRef(new Map<string, HTMLElement | null>());
  const spokeRefs = useRef(new Map<string, SVGLineElement | null>());
  const angle = useRef({ outer: 0, inner: 0 });
  const vel = useRef(0); // extra spin from dragging, radians per second
  const paused = useRef(false);
  const drag = useRef<{ x: number; t: number; moved: boolean } | null>(null);

  // wakes the loop after it has gone idle (reduced motion) or was off-screen
  const wake = useRef<() => void>(() => undefined);

  useEffect(() => {
    let raf = 0;
    let last = 0;
    let visible = true;

    const place = () => {
      for (const s of slots) {
        const el = nodeRefs.current.get(s.id);
        const r = s.ring === "outer" ? outerR : innerR;
        const a = s.base + (s.ring === "outer" ? angle.current.outer : angle.current.inner);
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r * TILT;
        const depth = Math.sin(a); // -1 far, +1 near
        const scale = 0.8 + (depth + 1) * 0.13;
        if (el) {
          el.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%) scale(${scale})`;
          el.style.zIndex = String(depth < 0 ? 1 : 4);
          el.style.opacity = String(0.5 + (depth + 1) * 0.25);
        }
        const spoke = spokeRefs.current.get(s.id);
        if (spoke) {
          spoke.setAttribute("x2", String(x));
          spoke.setAttribute("y2", String(y));
        }
      }
    };

    const tick = (now: number) => {
      raf = 0;
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (!drag.current) {
        const drive = reduce || paused.current ? 0 : 1;
        angle.current.outer += (OUTER_SPEED * drive + vel.current) * dt;
        angle.current.inner += (INNER_SPEED * drive - vel.current * 0.6) * dt;
        // inertia from a flick bleeds off smoothly, and settles quicker while the
        // pointer is still over the rings so a tile can be clicked
        vel.current *= Math.pow(paused.current ? 0.03 : 0.12, dt);
        if (Math.abs(vel.current) < 0.01) vel.current = 0;
      }
      place();
      // with reduced motion the rings only move while someone turns them
      const idle = reduce && !drag.current && vel.current === 0;
      if (visible && !idle) raf = requestAnimationFrame(tick);
    };

    const start = () => {
      if (raf) return;
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    wake.current = start;

    // no point spinning while the header is scrolled out of sight
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) start();
    });
    if (host.current) io.observe(host.current);

    place();
    start();
    return () => {
      cancelAnimationFrame(raf);
      raf = 0;
      io.disconnect();
      wake.current = () => undefined;
    };
  }, [slots, cx, cy, outerR, innerR, reduce]);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, t: performance.now(), moved: false };
    wake.current();
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    if (!d.moved && Math.abs(dx) < 3) return;
    if (!d.moved) {
      d.moved = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const now = performance.now();
    const da = dx / outerR;
    angle.current.outer += da;
    angle.current.inner -= da * 0.6;
    vel.current = (da / Math.max(1, now - d.t)) * 1000 * 0.9;
    d.x = e.clientX;
    d.t = now;
  };
  const onUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    if (d?.moved) {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
      // a release after a still hold should not fling
      if (performance.now() - d.t > 80) vel.current = 0;
    }
  };
  const swallowClickAfterDrag = useRef(false);

  const hovered = hover ? byId.get(hover) : undefined;
  const ellipse = (r: number, half: "back" | "front") =>
    half === "back" ? `M ${cx - r} ${cy} A ${r} ${r * TILT} 0 0 1 ${cx + r} ${cy}` : `M ${cx - r} ${cy} A ${r} ${r * TILT} 0 0 0 ${cx + r} ${cy}`;

  const tile = (s: Slot) => {
    const e = byId.get(s.id);
    if (!e) return null;
    const st = stateOf(e, selectedId);
    if (s.kind === "joint") {
      return (
        <span
          key={s.id}
          ref={(el) => void nodeRefs.current.set(s.id, el)}
          className="absolute left-0 top-0 block h-[6px] w-[6px] rounded-[1.5px] border"
          title={`${platformOf(e)}, not shown as a tile`}
          style={{
            background: e.confidence === "confirmed" ? "var(--mint)" : "var(--ground)",
            borderColor: e.confidence === "confirmed" ? "var(--mint)" : "var(--wire-hi)",
          }}
        />
      );
    }
    const label = s.ring === "outer" ? `${platformOf(e)}${e.confidence ? `, ${e.confidence}` : ""}` : `${TYPE_META[e.type].one}: ${e.label}`;
    const Glyph = s.ring === "outer" ? platformGlyph(platformOf(e)) : TYPE_META[e.type].icon;
    const px = s.ring === "outer" ? 28 : 22;
    return (
      <button
        key={s.id}
        ref={(el) => void nodeRefs.current.set(s.id, el)}
        tabIndex={-1}
        aria-label={label}
        onPointerEnter={() => setHover(s.id)}
        onPointerLeave={() => setHover((h) => (h === s.id ? null : h))}
        onClick={() => {
          if (swallowClickAfterDrag.current) return;
          onSelect(e.id);
        }}
        className={cn(
          "absolute left-0 top-0 flex items-center justify-center border transition-[box-shadow,border-color,background-color] duration-150",
          NODE_STYLE[st],
          hover === s.id && "!border-mint-2 !text-mint"
        )}
        style={{ width: px, height: px, borderRadius: s.ring === "outer" ? 8 : 6 }}
      >
        <Glyph size={s.ring === "outer" ? 15 : 12} weight={st === "confirmed" || st === "selected" ? "bold" : "regular"} />
      </button>
    );
  };

  return (
    <motion.div
      ref={host}
      className="relative flex-none cursor-grab select-none active:cursor-grabbing"
      style={{ width: W, height: H, touchAction: "pan-y" }}
      initial={{ opacity: 0, scale: 0.92, y: 10 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      transition={{ type: "spring", stiffness: 160, damping: 22 }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={(e) => {
        swallowClickAfterDrag.current = !!drag.current?.moved;
        onUp(e);
        window.setTimeout(() => (swallowClickAfterDrag.current = false), 0);
      }}
      onPointerCancel={onUp}
      onPointerEnter={() => (paused.current = true)}
      onPointerLeave={() => {
        paused.current = false;
        setHover(null);
      }}
      role="group"
      aria-label="Accounts and identifiers around the target. Drag to turn."
    >
      {/* the floor: light pooled under the target, then the back halves of the rings */}
      <svg width={W} height={H} className="absolute inset-0 overflow-visible" style={{ zIndex: 0 }} aria-hidden="true">
        <defs>
          <radialGradient id="vt-orbit-pool">
            <stop offset="0%" stopColor="rgba(78,139,95,.34)" />
            <stop offset="100%" stopColor="rgba(78,139,95,0)" />
          </radialGradient>
        </defs>
        <ellipse cx={cx} cy={cy} rx={outerR * 1.05} ry={outerR * TILT * 1.15} fill="url(#vt-orbit-pool)" />
        <ellipse cx={cx} cy={cy} rx={outerR + 9} ry={(outerR + 9) * TILT} fill="none" stroke="var(--wire)" strokeDasharray="1 5" />
        <path d={ellipse(outerR, "back")} fill="none" stroke="var(--wire-hi)" />
        <path d={ellipse(innerR, "back")} fill="none" stroke="var(--wire)" strokeDasharray="2 3" />
        {slots
          .filter((s) => s.kind === "tile")
          .map((s) => {
            const e = byId.get(s.id);
            const lit = e?.confidence === "confirmed";
            return (
              <line
                key={s.id}
                ref={(el) => void spokeRefs.current.set(s.id, el)}
                x1={cx}
                y1={cy}
                x2={cx}
                y2={cy}
                stroke={e?.id === selectedId ? "var(--mint-2)" : lit ? "var(--mint-line)" : "var(--wire)"}
                strokeWidth="1"
              />
            );
          })}
        <rect x={cx - 3} y={cy - 3} width="6" height="6" rx="1.5" fill="var(--mint)" />
      </svg>

      {slots.map(tile)}

      {/* the target stands on the centre joint */}
      <div className="absolute" style={{ left: cx - avatarSize / 2, top: cy - avatarSize - 10, zIndex: 2 }}>
        <span className="absolute left-1/2 top-full block h-[10px] w-px -translate-x-1/2 bg-mint-line" />
        <button
          tabIndex={-1}
          onClick={() => centre && !swallowClickAfterDrag.current && onSelect(centre.id)}
          aria-label={centre ? `${TYPE_META[centre.type].one}: ${centre.label}` : "Target"}
          className="block"
        >
          {avatar ? (
            <RemoteImg
              src={avatar}
              onError={avatarFailed}
              className={cn("block rounded-card border object-cover shadow-bloom", centre?.id === selectedId && "ring-1 ring-mint-2")}
              style={{ width: avatarSize, height: avatarSize, borderColor: "var(--mint-line)" }}
            />
          ) : (
            // solid backing so tiles passing behind do not show through the tinted tile
            <span className="block rounded-card bg-slab">
              <TypeTile type={centreType} size={avatarSize} state={centre?.id === selectedId ? "selected" : "seed"} className="!rounded-card" />
            </span>
          )}
        </button>
      </div>

      {/* front halves of the rings pass in front of the target's base */}
      <svg width={W} height={H} className="pointer-events-none absolute inset-0 overflow-visible" style={{ zIndex: 3 }} aria-hidden="true">
        <path d={ellipse(outerR, "front")} fill="none" stroke="var(--wire-hi)" />
        <path d={ellipse(innerR, "front")} fill="none" stroke="var(--wire)" strokeDasharray="2 3" />
      </svg>

      {hovered && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex justify-center">
          <span className="rounded-chip px-2 py-1 text-small text-ink floating">
            {hovered.type === "account" ? platformOf(hovered) : TYPE_META[hovered.type].one}
            <span className={cn("ml-2 text-ink-3", hovered.type !== "account" && isIdentifier(hovered) && "ident")}>
              {hovered.type === "account" ? (hovered.confidence ?? "") : hovered.label}
            </span>
          </span>
        </div>
      )}
    </motion.div>
  );
});
