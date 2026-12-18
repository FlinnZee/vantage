// How to read the board: a detail of the demo case drawn as the board draws it
// up close, with margin notes on what each mark means. Below 1280px it becomes a
// tree in the same language.

import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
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

function SpatialFigure() {
  const box = useRef<HTMLDivElement>(null);
  const fig = useRef<HTMLDivElement>(null);
  const cards = useRef(new Map<string, HTMLDivElement>());
  const notes = useRef(new Map<string, HTMLParagraphElement>());
  const [geo, setGeo] = useState<Geometry | null>(null);

  // the figure is drawn at its design size and scaled to fit, so cards and notes keep their proportions
  useLayoutEffect(() => {
    const outer = box.current;
    const root = fig.current;
    if (!outer || !root) return;
    const fitScale = () => root.style.setProperty("--k", String(Math.min(1, outer.clientWidth / READ_FIGURE.w)));
    const measure = () => {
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

  return (
    <div className="rf-box" ref={box}>
      <div className="rf" ref={fig}>
        <svg className="rf-lines" width={READ_FIGURE.w} height={READ_FIGURE.h} aria-hidden>
          {geo?.wires.map((w, i) => (
            <g key={i} className="rf-wire">
              <line x1={w.x1} y1={w.y1} x2={w.x2} y2={w.y2} />
              <rect x={w.mx - 3} y={w.my - 3} width={6} height={6} rx={1.5} />
            </g>
          ))}
          {geo?.leaders.map((l) => (
            <g key={l.id} className="rf-leader">
              <polyline points={l.points.map((p) => p.join(",")).join(" ")} />
              <line x1={l.tick[0]} y1={l.tick[1]} x2={l.tick[2]} y2={l.tick[3]} />
            </g>
          ))}
        </svg>
        {Object.entries(READ_FIGURE.cards).map(([label, at]) => (
          <div
            key={label}
            className="rf-card"
            ref={(el) => {
              if (el) cards.current.set(label, el);
            }}
            style={{ left: at.x, top: at.y }}
          >
            <EntityCard e={entity(label)} lead={label === "adaquill"} />
          </div>
        ))}
        {NOTES.map((n) => (
          <p
            key={n.id}
            className="anno rf-note"
            ref={(el) => {
              if (el) notes.current.set(n.id, el);
            }}
            style={{ left: n.box.x, top: n.box.y, width: n.box.w }}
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
  return (
    <li className="rt-item">
      <div className="rt-row">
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
      {children && <ol className="rt-list">{children}</ol>}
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

function Legend() {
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
        <ul className="legend-rows legend-marks">
          <li>
            <Specimen>
              <TypeTile type="username" size={28} state="seed" className="tt-bevel" />
            </Specimen>
            <span>What you searched.</span>
          </li>
          <li>
            <Specimen>
              <svg width="56" height="12" viewBox="0 0 56 12" className="spec-wire">
                <line x1="0" y1="6" x2="56" y2="6" />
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
        <div className="sec-head">
          <h2 className="h2" id="read-title">
            How to read the board
          </h2>
          <p className="lead">
            Zoom in and every tile becomes a card that says what it is, how it was found and how far to trust it. The marks mean the same thing in every view.
          </p>
        </div>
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
