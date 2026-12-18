// The demo board: SVG wires under DOM tiles, in the preset's design box. Tiles
// are buttons in landing order with a roving tab stop; their cards open on
// hover, focus or tap (see TileCard). After the run a tile can be dragged off
// its place (drag.ts): the board moves it and redraws its wires without a render.

import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type Ref, type RefObject } from "react";
import type { Entity } from "@app/engine/types";
import { cn } from "@app/lib/cn";
import { LANDINGS } from "../data/script";
import { LEADS, LINKS, entity, sourceName } from "../data/demo";
import type { Preset } from "../data/layouts";
import { TypeTile } from "../ui/Tile";
import { wireClear, type Box, type Pt } from "./geometry";
import { SPRING, play } from "./springs";
import type { RunState } from "./run";
import { CONFIDENCE_META, SEVERITY_LABEL, topSeverity, typeInfo } from "../data/types";

const SEV_HEX = { critical: "#ff6b62", high: "#ff9a57", medium: "#e9cd68", low: "#8fa3c0", info: "#7a7a7a" } as const;
const FLIGHT = "cubic-bezier(.16,1,.3,1)";
const SNAP = "cubic-bezier(.34,1.56,.64,1)";
const ZERO: Pt = { x: 0, y: 0 };

export const ORDER = LANDINGS.map((l) => l.label);
const ENTS = ORDER.map((label) => entity(label));

export function sizeOf(p: Preset, e: Entity): number {
  return e.seed ? p.seedTile : p.tile;
}

/** The colour of a result's worst finding, once the source that reports it has answered. */
function tintOf(e: Entity, s: RunState): keyof typeof SEV_HEX | null {
  if (e.label === "quill.example" && !s.quill) return null;
  return topSeverity(e);
}

/** "Reddit. Account. Likely. Method: profile URL answered 200. Found by Username footprint." */
function describe(e: Entity): string {
  if (e.seed) return `${e.label}. ${typeInfo(e.type).one}. What you searched.`;
  const parts = [`${e.label}.`, `${typeInfo(e.type).one}.`];
  if (e.confidence) parts.push(`${CONFIDENCE_META[e.confidence].label}.`);
  if (e.method) parts.push(`Method: ${e.method}.`);
  if (e.source) parts.push(`Found by ${sourceName(e.source)}.`);
  for (const f of e.findings ?? []) parts.push(`${SEVERITY_LABEL[f.severity]} finding: ${f.label} ${f.value}.`);
  if (LEADS.has(e.label)) parts.push("A lead nobody has followed yet.");
  return parts.join(" ");
}

const IDENT_TYPES = new Set(["email", "ip", "domain"]);

/** Roughly where a tile's name sits, in design pixels, so wires can stop short of it. */
function labelBox(p: Preset, label: string): Box | null {
  const spot = p.tiles[label];
  const place = spot.label ?? "below";
  if (place === "none") return null;
  const e = entity(label);
  const size = sizeOf(p, e);
  const em = p.labelSize;
  const w = label.length * em * (IDENT_TYPES.has(e.type) ? 0.56 : 0.54) + em * 0.7;
  const h = em * 1.3;
  const y = place === "above" ? spot.y - size / 2 - 7 - h : spot.y + size / 2 + 7;
  return { x: spot.x - w / 2, y, w, h };
}

const shift = (b: Box | null, o: Pt): Box | null => (b ? { ...b, x: b.x + o.x, y: b.y + o.y } : null);

/** A wire as drawn, with any tile that was dragged off its place moved by its offset, name and all. */
export function wireOf(p: Preset, from: string, to: string, offsets?: ReadonlyMap<string, Pt>) {
  const oa = offsets?.get(from) ?? ZERO;
  const ob = offsets?.get(to) ?? ZERO;
  const a = p.tiles[from];
  const b = p.tiles[to];
  return wireClear(
    { x: a.x + oa.x, y: a.y + oa.y },
    sizeOf(p, entity(from)),
    shift(labelBox(p, from), oa),
    { x: b.x + ob.x, y: b.y + ob.y },
    sizeOf(p, entity(to)),
    shift(labelBox(p, to), ob),
  );
}

interface WireProps {
  p: Preset;
  from: string;
  to: string;
  drawn: boolean;
  instant: boolean;
  hot: boolean;
  /** hands the line and its joint to the board, which moves them while a tile is dragged */
  bind: (key: string, line: SVGLineElement | null, joint: SVGRectElement | null) => void;
}

function Wire({ p, from, to, drawn, instant, hot, bind }: WireProps) {
  const w = wireOf(p, from, to);
  const line = useRef<SVGLineElement>(null);
  const joint = useRef<SVGRectElement>(null);
  useLayoutEffect(() => {
    bind(`${from}>${to}`, line.current, joint.current);
    return () => bind(`${from}>${to}`, null, null);
  }, [bind, from, to]);
  useLayoutEffect(() => {
    if (!drawn || instant) return;
    play(line.current, [{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 320, easing: FLIGHT });
    play(joint.current, [{ transform: "scale(0)" }, { transform: "scale(1)" }], { duration: 160, delay: 300, easing: SNAP });
  }, [drawn, instant]);
  return (
    <g className="hb-wire" data-on={drawn || undefined} data-hot={hot || undefined}>
      <line ref={line} x1={w.x1} y1={w.y1} x2={w.x2} y2={w.y2} pathLength={1} />
      <rect ref={joint} x={w.mx - 3} y={w.my - 3} width={6} height={6} rx={1.5} />
    </g>
  );
}

interface TileProps {
  p: Preset;
  e: Entity;
  index: number;
  s: RunState;
  stop: boolean;
  onActivate: (label: string | null, how: "hover" | "focus" | "tap") => void;
  onKey: (e: KeyboardEvent, index: number) => void;
}

const Tile = forwardRef<HTMLButtonElement, TileProps>(function Tile({ p, e, index, s, stop, onActivate, onKey }, ref) {
  const spot = p.tiles[e.label];
  const size = sizeOf(p, e);
  const landed = s.landed > index;
  const tint = tintOf(e, s);
  const tone = e.seed ? "seed" : tint ? "alarm" : undefined;
  const place = spot.label ?? "below";
  const lead = LEADS.has(e.label);
  const body = useRef<HTMLSpanElement>(null);
  const face = useRef<HTMLSpanElement>(null);
  const shadow = useRef<HTMLSpanElement>(null);
  const ring = useRef<HTMLSpanElement>(null);
  const landing = LANDINGS[index];
  const pointer = useRef("mouse");

  // fly out of whatever found it, then pop like a new node on the board
  useLayoutEffect(() => {
    if (!landed || s.instant) return;
    // the seed is where the lens folds down: a ring spreads from it as it touches
    if (e.seed) {
      play(ring.current, [{ transform: "scale(1)", opacity: 0.6 }, { transform: "scale(2.2)", opacity: 0 }], { duration: 560, easing: FLIGHT, fill: "none" });
      return;
    }
    const parent = LINKS.find((l) => l.to === e.label)?.from;
    const from = parent ? p.tiles[parent] : spot;
    const dx = landing.drop ? 0 : from.x - spot.x;
    const dy = landing.drop ? -14 : from.y - spot.y;
    // the flight is its own property, so it adds to the height the tile stands at
    play(body.current, [{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], {
      duration: landing.drop ? 260 : 520,
      easing: landing.drop ? SNAP : FLIGHT,
    });
    // it arrives lifted off the board and settles onto it, its shadow tightening under it
    play(
      face.current,
      [
        { transform: "translateZ(26px) scale(.6)", opacity: 0 },
        { opacity: 1, offset: 0.4 },
        { transform: "translateZ(0) scale(1)", opacity: 1 },
      ],
      SPRING.pop,
    );
    // its own property, so the shadow stays down on the plane under the raised tile
    play(
      shadow.current,
      [
        { scale: ".5", opacity: 0 },
        { scale: "1.25", opacity: 0.35, offset: 0.4 },
        { scale: "1", opacity: 1 },
      ],
      { ...SPRING.pop, easing: FLIGHT },
    );
    // and a ring spreads over the board where it touches down
    play(ring.current, [{ transform: "scale(1)", opacity: 0.6 }, { transform: "scale(1.7)", opacity: 0 }], {
      duration: 460,
      delay: landing.drop ? 200 : 420,
      easing: FLIGHT,
      fill: "none",
    });
    // landing with a finding: one flash in the colour of the worst one
    if (tint) flash(face.current, tint, 200);
  }, [landed]); // only when it lands, not when its tone changes later

  // quill.example turns medium when Mail security answers
  const quillLit = e.label === "quill.example" && s.quill;
  useLayoutEffect(() => {
    if (quillLit && !s.instant) flash(face.current, "medium", 0);
  }, [quillLit]); // once, when the finding arrives

  return (
    <button
      ref={ref}
      type="button"
      className="hb-tile"
      data-label={e.label}
      data-tone={tone}
      data-landed={landed || undefined}
      tabIndex={landed && stop ? 0 : -1}
      aria-label={describe(e)}
      style={
        {
          left: spot.x - size / 2,
          top: spot.y - size / 2,
          width: size,
          height: size,
          "--tint": tint ? `var(--sev-${tint})` : undefined,
          "--k": lead ? [...LEADS].indexOf(e.label) : 0,
        } as CSSProperties
      }
      onPointerDown={(ev) => {
        pointer.current = ev.pointerType;
      }}
      onPointerEnter={(ev) => ev.pointerType === "mouse" && onActivate(e.label, "hover")}
      onPointerLeave={(ev) => ev.pointerType === "mouse" && onActivate(null, "hover")}
      onClick={(ev) => {
        // the mouse already shows the card on hover; a tap or a key press toggles it
        if (ev.detail === 0 || pointer.current !== "mouse") onActivate(e.label, "tap");
      }}
      onFocus={() => onActivate(e.label, "focus")}
      onBlur={() => onActivate(null, "focus")}
      onKeyDown={(ev) => onKey(ev, index)}
    >
      <span ref={ring} className="hb-ring" aria-hidden />
      <span ref={body} className="hb-body">
        <span ref={shadow} className="hb-shadow" aria-hidden />
        <span ref={face} className="hb-face">
          <TypeTile type={e.type} size={size} state={tone === "seed" ? "seed" : tone === "alarm" ? "alarm" : "idle"} className="tt-bevel" />
        </span>
        {place !== "none" && (
          <span className={cn("hb-label", e.type === "email" || e.type === "ip" || e.type === "domain" ? "hb-label-ident" : undefined)} data-place={place} aria-hidden>
            {e.label}
          </span>
        )}
        {lead && <span className="hb-lead" aria-hidden />}
      </span>
    </button>
  );
});

function flash(el: HTMLElement | null, sev: keyof typeof SEV_HEX, delay: number) {
  const c = SEV_HEX[sev];
  play(
    el,
    [
      { filter: "drop-shadow(0 0 0 transparent)" },
      { filter: `drop-shadow(0 0 9px ${c})`, offset: 0.35 },
      { filter: "drop-shadow(0 0 0 transparent)" },
    ],
    { duration: 520, delay, easing: "ease-out", fill: "none" },
  );
}

/** What the page can do to the board without a render: drag a tile off its place, wires and all. */
export interface BoardHandle {
  /** moves a tile (dx, dy) design pixels off its place and redraws its wires; (0, 0) puts it back */
  moveTile(label: string, dx: number, dy: number): void;
  offset(label: string): Pt;
  /** where a link's wire is drawn now */
  wire(from: string, to: string): ReturnType<typeof wireOf>;
  /** the signal that runs along a wire after the run */
  signal(): SVGRectElement | null;
  /** every tile back where the case put it */
  reset(): void;
}

interface BoardProps {
  p: Preset;
  s: RunState;
  stop: number;
  hot: string | null;
  tiles: RefObject<(HTMLButtonElement | null)[]>;
  onActivate: TileProps["onActivate"];
  onKey: TileProps["onKey"];
  handle?: Ref<BoardHandle>;
}

export function Board({ p, s, stop, hot, tiles, onActivate, onKey, handle }: BoardProps) {
  const wires = useRef(new Map<string, { line: SVGLineElement; joint: SVGRectElement }>());
  const offsets = useRef(new Map<string, Pt>());
  const preset = useRef(p);
  preset.current = p;
  const amb = useRef<SVGRectElement>(null);
  const bind = useCallback((key: string, line: SVGLineElement | null, joint: SVGRectElement | null) => {
    if (line && joint) wires.current.set(key, { line, joint });
    else wires.current.delete(key);
  }, []);

  const moveTile = useCallback(
    (label: string, dx: number, dy: number) => {
      const p = preset.current;
      if (dx || dy) offsets.current.set(label, { x: dx, y: dy });
      else offsets.current.delete(label);
      const el = tiles.current[ORDER.indexOf(label)];
      // translate, not left and top: nothing is laid out again while it moves
      if (el) el.style.translate = dx || dy ? `${dx}px ${dy}px` : "";
      for (const l of LINKS) {
        if (l.from !== label && l.to !== label) continue;
        const w = wires.current.get(`${l.from}>${l.to}`);
        if (!w) continue;
        const g = wireOf(p, l.from, l.to, offsets.current);
        w.line.setAttribute("x1", String(g.x1));
        w.line.setAttribute("y1", String(g.y1));
        w.line.setAttribute("x2", String(g.x2));
        w.line.setAttribute("y2", String(g.y2));
        w.joint.setAttribute("x", String(g.mx - 3));
        w.joint.setAttribute("y", String(g.my - 3));
      }
    },
    [tiles],
  );
  const reset = useCallback(() => {
    for (const label of [...offsets.current.keys()]) moveTile(label, 0, 0);
  }, [moveTile]);

  useImperativeHandle(
    handle,
    () => ({
      moveTile,
      offset: (label) => offsets.current.get(label) ?? ZERO,
      wire: (from, to) => wireOf(preset.current, from, to, offsets.current),
      signal: () => amb.current,
      reset,
    }),
    [moveTile, reset],
  );

  // the other layout starts with every tile where the case put it
  useLayoutEffect(() => reset, [p.name, reset]);

  return (
    <>
      <svg className="hb-wires" width={p.w} height={p.h} aria-hidden>
        {LINKS.map((l) => (
          <Wire
            key={`${l.from}>${l.to}`}
            p={p}
            from={l.from}
            to={l.to}
            drawn={s.landed > ORDER.indexOf(l.to)}
            instant={s.instant}
            hot={hot === l.from || hot === l.to}
            bind={bind}
          />
        ))}
        <rect ref={amb} className="hb-amb" x={-2.5} y={-2.5} width={5} height={5} rx={1.2} />
      </svg>
      {ENTS.map((e, i) => (
        <Tile
          key={e.label}
          ref={(el) => {
            tiles.current[i] = el;
          }}
          p={p}
          e={e}
          index={i}
          s={s}
          stop={stop === i}
          onActivate={onActivate}
          onKey={onKey}
        />
      ))}
    </>
  );
}
