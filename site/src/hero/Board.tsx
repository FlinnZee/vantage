// The demo board: SVG wires under DOM tiles, in the preset's design box. Tiles
// are buttons in landing order with a roving tab stop; their cards open on
// hover, focus or tap (see TileCard).

import { forwardRef, useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import type { Entity } from "@app/engine/types";
import { CONFIDENCE_META, SEVERITY_LABEL, TYPE_META, topSeverity } from "@app/lib/entity";
import { cn } from "@app/lib/cn";
import { LANDINGS } from "../data/script";
import { LEADS, LINKS, entity, sourceName } from "../data/demo";
import type { Preset } from "../data/layouts";
import { TypeTile } from "../ui/Tile";
import { wireClear, type Box } from "./geometry";
import type { RunState } from "./run";

const SEV_HEX = { critical: "#ff6b62", high: "#ff9a57", medium: "#e9cd68", low: "#8fa3c0", info: "#7a7a7a" } as const;
const FLIGHT = "cubic-bezier(.16,1,.3,1)";
const SNAP = "cubic-bezier(.34,1.56,.64,1)";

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
  if (e.seed) return `${e.label}. ${TYPE_META[e.type].one}. What you searched.`;
  const parts = [`${e.label}.`, `${TYPE_META[e.type].one}.`];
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

function Wire({ p, from, to, drawn, instant, hot }: { p: Preset; from: string; to: string; drawn: boolean; instant: boolean; hot: boolean }) {
  const a = entity(from);
  const b = entity(to);
  const w = wireClear(p.tiles[from], sizeOf(p, a), labelBox(p, from), p.tiles[to], sizeOf(p, b), labelBox(p, to));
  const line = useRef<SVGLineElement>(null);
  const joint = useRef<SVGRectElement>(null);
  useLayoutEffect(() => {
    if (!drawn || instant) return;
    line.current?.animate([{ strokeDashoffset: 1 }, { strokeDashoffset: 0 }], { duration: 320, easing: FLIGHT, fill: "backwards" });
    joint.current?.animate([{ transform: "scale(0)" }, { transform: "scale(1)" }], { duration: 160, delay: 300, easing: SNAP, fill: "backwards" });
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
  const landing = LANDINGS[index];
  const pointer = useRef("mouse");

  // fly out of whatever found it, then pop like a new node on the board
  useLayoutEffect(() => {
    if (!landed || s.instant || e.seed) return;
    const parent = LINKS.find((l) => l.to === e.label)?.from;
    const from = parent ? p.tiles[parent] : spot;
    const dx = landing.drop ? 0 : from.x - spot.x;
    const dy = landing.drop ? -14 : from.y - spot.y;
    body.current?.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }], {
      duration: landing.drop ? 260 : 520,
      easing: landing.drop ? SNAP : FLIGHT,
      fill: "backwards",
    });
    // it arrives lifted off the board and settles onto it, its shadow tightening under it
    face.current?.animate(
      [
        { transform: "translateZ(26px) scale(.6)", opacity: 0 },
        { opacity: 1, offset: 0.4 },
        { transform: "translateZ(0) scale(1)", opacity: 1 },
      ],
      { duration: 680, easing: SNAP, fill: "backwards" },
    );
    shadow.current?.animate(
      [
        { transform: "scale(.5)", opacity: 0 },
        { transform: "scale(1.25)", opacity: 0.35, offset: 0.4 },
        { transform: "scale(1)", opacity: 1 },
      ],
      { duration: 680, easing: FLIGHT, fill: "backwards" },
    );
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
  el?.animate(
    [
      { filter: "drop-shadow(0 0 0 transparent)" },
      { filter: `drop-shadow(0 0 9px ${c})`, offset: 0.35 },
      { filter: "drop-shadow(0 0 0 transparent)" },
    ],
    { duration: 520, delay, easing: "ease-out" },
  );
}

interface BoardProps {
  p: Preset;
  s: RunState;
  stop: number;
  hot: string | null;
  tiles: RefObject<(HTMLButtonElement | null)[]>;
  onActivate: TileProps["onActivate"];
  onKey: TileProps["onKey"];
}

export function Board({ p, s, stop, hot, tiles, onActivate, onKey }: BoardProps) {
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
          />
        ))}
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
