// How to read the board: a detail of the demo case drawn as the board draws it
// up close, with margin notes on what each mark means. Below 1280px it becomes a
// tree in the same language.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { Confidence, Severity } from "@app/engine/types";
import { FINDINGS_BY_SEVERITY, entity, methodSentence, sourceName } from "../data/demo";
import { READ_FIGURE } from "../data/layouts";
import sites from "../data/sites.json";
import { ConfidenceBadge } from "../ui/Badge";
import { EntityCard } from "../ui/Card";
import { Figure } from "../ui/Figure";
import { Joint } from "../ui/Joint";
import { SevPill } from "../ui/SevPill";
import { TypeTile } from "../ui/Tile";
import { Annotation } from "../ui/Annotation";
import { CONFIDENCE_META } from "../data/types";
import { onReveal, useReveal } from "../motion/reveal";
import { disarm, useArm } from "../motion/useArm";
import { SecHead } from "./SecHead";

const ACCOUNTS = ["GitHub", "Mastodon", "Reddit", "Keybase", "Codeberg", "Chess.com", "Strava"].filter((l) => entity(l).source === "Username footprint").length;
const breach = entity("ExampleShop").findings![0];

type Dir = "down" | "up" | "right" | "left" | "elbow";
type Part = "bottom" | "badge" | "badge-bottom" | "lead" | "finding" | "joint";

interface Note {
  id: string;
  card: string;
  part: Part;
  dir: Dir;
  box: { x: number; y: number; w: number };
  mark?: ReactNode;
  title: string;
  text: string;
}

const NOTES: Note[] = [
  {
    id: "typed",
    card: "ada-quill",
    part: "bottom",
    dir: "down",
    box: { x: 24, y: 384, w: 240 },
    title: "What you typed.",
    text: "Vantage read its shape as a username before anything was sent.",
  },
  {
    id: "answered",
    card: "GitHub",
    part: "joint",
    dir: "up",
    box: { x: 214, y: 168, w: 230 },
    mark: <Joint state="done" />,
    title: "A link, drawn when a source answered.",
    text: `Username footprint looked for ada-quill on ${sites.length} sites and found ${ACCOUNTS} accounts.`,
  },
  {
    id: "likely",
    card: "Reddit",
    part: "badge",
    dir: "right",
    box: { x: 300, y: 56, w: 230 },
    mark: <ConfidenceBadge value="likely" compact />,
    title: methodSentence(entity("Reddit").method!),
    text: "Something is there, but nothing yet ties it to the same person.",
  },
  {
    id: "confirmed",
    card: "GitHub",
    part: "badge-bottom",
    dir: "down",
    box: { x: 366, y: 390, w: 230 },
    mark: <ConfidenceBadge value="confirmed" compact />,
    title: methodSentence(entity("GitHub").method!),
    text: CONFIDENCE_META.confirmed.explain,
  },
  {
    id: "lead",
    card: "adaquill",
    part: "lead",
    dir: "elbow",
    box: { x: 1000, y: 164, w: 232 },
    mark: <ConfidenceBadge value="unverified" compact />,
    title: methodSentence(entity("adaquill").method!),
    text: "A guess to check, not a result. The square on its edge is a lead nobody has followed yet: in the app, click it or press E.",
  },
  {
    id: "breach",
    card: "ExampleShop",
    part: "finding",
    dir: "left",
    box: { x: 650, y: 504, w: 238 },
    mark: <SevPill value={breach.severity} />,
    title: `${breach.label} ${breach.value}.`,
    text: `Reported by ${sourceName(breach.source)}, which names the breach and the kinds of data in it, never the data.`,
  },
];

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function exitAt(hw: number, hh: number, dx: number, dy: number): number {
  const tx = dx ? hw / Math.abs(dx) : Infinity;
  const ty = dy ? hh / Math.abs(dy) : Infinity;
  return Math.min(tx, ty);
}

/** A straight wire between two card rectangles, from edge to edge. */
function wireBetween(a: Rect, b: Rect, gap = 6) {
  const ax = a.x + a.w / 2;
  const ay = a.y + a.h / 2;
  const dx = b.x + b.w / 2 - ax;
  const dy = b.y + b.h / 2 - ay;
  const t1 = exitAt(a.w / 2 + gap, a.h / 2 + gap, dx, dy);
  const t2 = 1 - exitAt(b.w / 2 + gap, b.h / 2 + gap, dx, dy);
  const x1 = ax + dx * t1;
  const y1 = ay + dy * t1;
  const x2 = ax + dx * t2;
  const y2 = ay + dy * t2;
  return { x1, y1, x2, y2, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 };
}

/** Development check: every wire shows at least 48px, and its joint sits on it, clear of every card. */
function checkWires(wires: ReturnType<typeof wireBetween>[], cards: Rect[]): void {
  wires.forEach((w, i) => {
    const [a, b] = READ_FIGURE.links[i];
    const length = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);
    const inside = cards.some((c) => w.mx > c.x - 4 && w.mx < c.x + c.w + 4 && w.my > c.y - 4 && w.my < c.y + c.h + 4);
    if (length < 48 || inside) console.warn(`Read figure: the wire ${a} to ${b} is ${Math.round(length)}px${inside ? " and its joint is under a card" : ""}.`);
  });
}

interface Geometry {
  wires: ReturnType<typeof wireBetween>[];
  leaders: { id: string; points: [number, number][]; tick: [number, number, number, number] }[];
}

/** where it leads: ada-quill to GitHub to the email to the shop that lost it (indices into READ_FIGURE.links) */
const PASS = [1, 3, 5];
const NOTED = new Set(NOTES.map((n) => n.card));

function SpatialFigure() {
  const box = useRef<HTMLDivElement>(null);
  const fig = useRef<HTMLDivElement>(null);
  const lines = useRef<SVGSVGElement>(null);
  const cards = useRef(new Map<string, HTMLDivElement>());
  const notes = useRef(new Map<string, HTMLParagraphElement>());
  const wireEls = useRef<(SVGGElement | null)[]>([]);
  const leaderEls = useRef(new Map<string, SVGGElement>());
  const [geo, setGeo] = useState<Geometry | null>(null);
  const [hot, setHot] = useState<string | null>(null);
  const [pass, setPass] = useState(false);
  const armed = useArm(fig);
  /** the cards are landing: measuring waits until they are down */
  const busy = useRef(false);
  const pending = useRef(false);
  const remeasure = useRef(() => {});
  const geoNow = useRef<Geometry | null>(null);
  geoNow.current = geo;

  // the figure is drawn at its design size and scaled to fit, so cards and notes keep their proportions
  useLayoutEffect(() => {
    const outer = box.current;
    const root = fig.current;
    if (!outer || !root) return;
    const fitScale = () => root.style.setProperty("--k", String(Math.min(1, outer.clientWidth / READ_FIGURE.w)));
    const read = () => {
      const k = Math.min(1, outer.clientWidth / READ_FIGURE.w);
      const fr = root.getBoundingClientRect();
      if (!fr.width || !k) return;
      const rel = (el: Element): Rect => {
        const r = el.getBoundingClientRect();
        return { x: (r.left - fr.left) / k, y: (r.top - fr.top) / k, w: r.width / k, h: r.height / k };
      };
      const rects = new Map([...cards.current].map(([label, el]) => [label, rel(el)]));
      const wires = READ_FIGURE.links.map(([a, b]) => wireBetween(rects.get(a)!, rects.get(b)!));
      if (import.meta.env.DEV) checkWires(wires, [...rects.values()]);
      const joint = wires[READ_FIGURE.links.findIndex(([a, b]) => a === "ada-quill" && b === "GitHub")];
      const leaders = NOTES.map((n) => {
        const card = rects.get(n.card)!;
        const el = cards.current.get(n.card)!;
        const note = rel(notes.current.get(n.id)!);
        const part = (sel: string) => rel(el.querySelector(sel)!);
        let a: [number, number];
        if (n.part === "bottom") a = [card.x + card.w / 2, card.y + card.h];
        else if (n.part === "joint") a = [joint.mx, joint.my - 5];
        else if (n.part === "badge") {
          const b = part(".badge");
          a = [b.x + b.w, b.y + b.h / 2];
        } else if (n.part === "badge-bottom") {
          const b = part(".badge");
          a = [b.x + b.w / 2, card.y + card.h];
        } else if (n.part === "lead") {
          const b = part(".lead-sq");
          a = [b.x + b.w, b.y + b.h / 2];
        } else {
          const b = part(".card-findings");
          a = [card.x, b.y + b.h / 2];
        }
        const [ax, ay] = a;
        const gap = 7;
        let points: [number, number][];
        let tick: [number, number, number, number];
        if (n.dir === "down") {
          points = [a, [ax, note.y - gap]];
          tick = [ax - 2.5, ay, ax + 2.5, ay];
        } else if (n.dir === "up") {
          points = [a, [ax, note.y + note.h + gap]];
          tick = [ax - 2.5, ay, ax + 2.5, ay];
        } else if (n.dir === "right") {
          points = [a, [note.x - gap, ay]];
          tick = [ax, ay - 2.5, ax, ay + 2.5];
        } else if (n.dir === "left") {
          points = [a, [note.x + note.w + gap, ay]];
          tick = [ax, ay - 2.5, ax, ay + 2.5];
        } else {
          const kx = ax + 16;
          points = [a, [kx, ay], [kx, note.y - gap]];
          tick = [ax, ay - 2.5, ax, ay + 2.5];
        }
        return { id: n.id, points, tick };
      });
      setGeo({ wires, leaders });
    };
    // Read the figure flat: the stand-up tilts the box, and a tilted read would bake the tilt
    // into every wire. Off and back on in one task, so nothing paints in between. Never while
    // the cards are landing either: their parts are off their places then.
    const measure = () => {
      if (busy.current) {
        pending.current = true;
        return;
      }
      const was = outer.style.animation;
      outer.style.animation = "none";
      read();
      outer.style.animation = was;
    };
    remeasure.current = measure;
    const both = () => {
      fitScale();
      measure();
    };
    both();
    const ro = new ResizeObserver(both);
    ro.observe(outer);
    void document.fonts.ready.then(both);
    return () => ro.disconnect();
  }, []);

  // assemble once, when a third of the figure is on screen and has stayed there a moment
  const hasGeo = !!geo;
  const played = useRef(false);
  useEffect(() => {
    const outer = box.current;
    const root = fig.current;
    if (!armed || !hasGeo || !outer || !root || played.current) return;
    const timers: number[] = [];
    const later = (fn: () => void, ms: number) => timers.push(window.setTimeout(fn, ms));
    let dead = false;
    const stop = onReveal(outer, { rootMargin: "0px", threshold: 0.35, dwell: 150 }, () => {
      played.current = true;
      busy.current = true;
      void import("./choreo").then(({ assembleRead, passRead }) => {
        if (dead) return;
        disarm(root);
        const end = assembleRead({
          cards: cards.current,
          wires: READ_FIGURE.links.map(([, to], i) => ({ to, g: wireEls.current[i] })),
          notes: NOTES.map((n) => ({ card: n.card, p: notes.current.get(n.id), g: leaderEls.current.get(n.id) })),
        });
        later(() => {
          busy.current = false;
          if (pending.current) {
            pending.current = false;
            remeasure.current();
          }
        }, end);
        // then, once, where it leads: a signal follows the case from what you typed to the breach
        later(() => {
          const svg = lines.current;
          const g = geoNow.current;
          if (!svg || !g) return;
          const at = passRead(
            svg,
            PASS.map((i) => [
              [g.wires[i].x1, g.wires[i].y1],
              [g.wires[i].x2, g.wires[i].y2],
            ]),
            cards.current.get("ExampleShop")?.querySelector(".card-findings"),
          );
          later(() => setPass(true), at);
          later(() => setPass(false), at + 1200);
        }, 2400);
      });
    });
    return () => {
      dead = true;
      stop();
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [armed, hasGeo]);

  // a card and its notes light together under the pointer
  const enter = (label: string) => (e: PointerEvent) => {
    if (e.pointerType === "mouse" && NOTED.has(label)) setHot(label);
  };
  const leave = () => setHot(null);

  return (
    <div className="rf-box" ref={box}>
      <div className="rf" ref={fig} data-hot={hot ? "" : undefined}>
        <svg className="rf-lines" width={READ_FIGURE.w} height={READ_FIGURE.h} aria-hidden ref={lines}>
          {geo?.wires.map((w, i) => (
            <g
              key={i}
              className="rf-wire"
              ref={(el) => {
                wireEls.current[i] = el;
              }}
            >
              <line className="draw" pathLength={1} x1={w.x1} y1={w.y1} x2={w.x2} y2={w.y2} />
              <rect x={w.mx - 3} y={w.my - 3} width={6} height={6} rx={1.5} />
            </g>
          ))}
          {geo?.leaders.map((l) => {
            const card = NOTES.find((n) => n.id === l.id)!.card;
            return (
              <g
                key={l.id}
                className="rf-leader"
                data-hot={hot === card || undefined}
                data-pass={(pass && l.id === "breach") || undefined}
                ref={(el) => {
                  if (el) leaderEls.current.set(l.id, el);
                }}
              >
                <polyline className="draw" pathLength={1} points={l.points.map((p) => p.join(",")).join(" ")} />
                <line x1={l.tick[0]} y1={l.tick[1]} x2={l.tick[2]} y2={l.tick[3]} />
              </g>
            );
          })}
        </svg>
        {Object.entries(READ_FIGURE.cards).map(([label, at]) => (
          <div
            key={label}
            className="rf-card"
            data-hot={hot === label || undefined}
            ref={(el) => {
              if (el) cards.current.set(label, el);
            }}
            style={{ left: at.x, top: at.y }}
            onPointerEnter={enter(label)}
            onPointerLeave={leave}
          >
            <EntityCard e={entity(label)} lead={label === "adaquill"} />
          </div>
        ))}
        {NOTES.map((n) => (
          <p
            key={n.id}
            className="anno rf-note"
            data-hot={hot === n.card || undefined}
            data-pass={(pass && n.id === "breach") || undefined}
            ref={(el) => {
              if (el) notes.current.set(n.id, el);
            }}
            style={{ left: n.box.x, top: n.box.y, width: n.box.w }}
            onPointerEnter={enter(n.card)}
            onPointerLeave={leave}
          >
            {n.mark && <span className="anno-mark">{n.mark}</span>}
            <b>{n.title}</b> {n.text}
          </p>
        ))}
      </div>
    </div>
  );
}

function TreeItem({ label, children }: { label: string; children?: ReactNode }) {
  const notes = NOTES.filter((n) => n.card === label);
  const row = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  // each row slides off the line once; the line itself is drawn by the scroll where it can be
  useReveal(row, { rootMargin: "0px", threshold: 0.2 });
  useReveal(list, { rootMargin: "0px", threshold: 0.2 });
  return (
    <li className="rt-item">
      <div className="rt-row" ref={row} data-rv>
        <EntityCard e={entity(label)} lead={label === "adaquill"} className="rt-card" />
        {notes.length > 0 && (
          <div className="rt-notes">
            {notes.map((n) => (
              <Annotation key={n.id} mark={n.mark} title={n.title}>
                {n.text}
              </Annotation>
            ))}
          </div>
        )}
      </div>
      {children && (
        <ol className="rt-list" ref={list} data-rv>
          {children}
        </ol>
      )}
    </li>
  );
}

function TreeFigure() {
  return (
    <ol className="rt" aria-label="A detail of the demo case">
      <TreeItem label="ada-quill">
        <TreeItem label="Reddit" />
        <TreeItem label="GitHub">
          <TreeItem label="Ada Quill">
            <TreeItem label="adaquill" />
          </TreeItem>
          <TreeItem label="ada.quill@example.com">
            <TreeItem label="ExampleShop" />
          </TreeItem>
        </TreeItem>
      </TreeItem>
    </ol>
  );
}

const SEVERITIES: Severity[] = ["info", "low", "medium", "high", "critical"];
const WORDS = ["no", "one", "two", "three", "four", "five", "six"];
const word = (n: number) => WORDS[n] ?? String(n);

function Specimen({ children }: { children: ReactNode }) {
  return <span className="spec-mark" aria-hidden>{children}</span>;
}

/** The legend's marks perform once, as they come into view (choreo.ts). */
function useLegendMarks(list: RefObject<HTMLUListElement | null>) {
  const armed = useArm(list);
  useEffect(() => {
    const ul = list.current;
    if (!armed || !ul) return;
    const timers: number[] = [];
    let dead = false;
    const stop = onReveal(ul, { rootMargin: "0px", threshold: 0.4, dwell: 150 }, () =>
      import("./choreo").then(({ performLegend }) => {
        if (dead) return;
        performLegend(ul, (fn, ms) => timers.push(window.setTimeout(fn, ms)));
        disarm(ul);
      }),
    );
    return () => {
      dead = true;
      stop();
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [armed, list]);
}

function Legend() {
  const marks = useRef<HTMLUListElement>(null);
  useLegendMarks(marks);
  const high = FINDINGS_BY_SEVERITY.high ?? 0;
  const medium = FINDINGS_BY_SEVERITY.medium ?? 0;
  const total = Object.values(FINDINGS_BY_SEVERITY).reduce((a, b) => a + b, 0);
  return (
    <div className="legend">
      <div className="legend-text">
        <h3 className="h3">How sure</h3>
        <ul className="legend-rows">
          {(["confirmed", "likely", "unverified"] as Confidence[]).map((c) => (
            <li key={c}>
              <span className="legend-key">
                <ConfidenceBadge value={c} />
              </span>
              <span>{CONFIDENCE_META[c].explain}</span>
            </li>
          ))}
        </ul>

        <h3 className="h3 legend-h">What needs a look</h3>
        <p className="body">
          Findings sit on the result they belong to and name the source that reported them. Each is rated, from least to most serious:
        </p>
        <p className="legend-pills">
          {SEVERITIES.map((s) => (
            <SevPill key={s} value={s} />
          ))}
        </p>
        <p className="body">
          The demo case has {word(total)}: {word(high)} high and {word(medium)} medium.
        </p>

        <h3 className="h3 legend-h">What the marks mean</h3>
        <ul className="legend-rows legend-marks" ref={marks}>
          <li>
            <Specimen>
              <TypeTile type="username" size={28} state="seed" className="tt-bevel" />
            </Specimen>
            <span>What you searched.</span>
          </li>
          <li>
            <Specimen>
              <svg width="56" height="12" viewBox="0 0 56 12" className="spec-wire">
                <line className="draw" pathLength={1} x1="0" y1="6" x2="56" y2="6" />
                <rect x="25" y="3" width="6" height="6" rx="1.5" />
              </svg>
            </Specimen>
            <span>A link. In the app, hover it to see how the two are related.</span>
          </li>
          <li>
            <Specimen>
              <span className="spec-lead">
                <TypeTile type="account" size={28} className="tt-bevel" />
                <span className="lead-sq" />
              </span>
            </Specimen>
            <span>A lead nobody has followed yet.</span>
          </li>
          <li>
            <Specimen>
              <span style={{ "--tint": "var(--sev-high)" } as CSSProperties}>
                <TypeTile type="breach" size={28} state="alarm" className="tt-bevel" />
              </span>
            </Specimen>
            <span>A result with a finding. The colour is its most serious one.</span>
          </li>
          <li>
            <Specimen>
              <span className="spec-joints">
                <Joint state="done" />
                <Joint state="done" />
                <Joint state="done" />
                <Joint />
                <Joint />
              </span>
            </Specimen>
            <span>Sources in a run: hollow while they work, mint once they answer.</span>
          </li>
        </ul>
      </div>
      <Figure name="findings" width="min(380px, 100vw - 40px)" className="legend-fig" />
    </div>
  );
}

export function Read() {
  return (
    <section className="sec" id="read" aria-labelledby="read-title">
      <div className="wrap">
        <SecHead id="read" title="How to read the board">
          Zoom in and every tile becomes a card that says what it is, how it was found and how far to trust it. The marks mean the same thing in every view.
        </SecHead>
        <figure className="read-fig">
          <SpatialFigure />
          <TreeFigure />
          <figcaption className="small read-cap">A detail of the demo case, drawn the way the board draws it up close.</figcaption>
        </figure>
        <Legend />
      </div>
    </section>
  );
}
