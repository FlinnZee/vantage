// The sources: which ones answer for each kind of input. Type something and the
// matrix lights the column Vantage would ask; the hero's probe selects here too.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import { detectKind } from "@app/lib/detect";
import { cn } from "@app/lib/cn";
import sites from "../data/sites.json";
import { COUNT, FOLLOW_ONLY, INPUT_TYPES, KEYED, KEY_SERVICES, MATRIX_ROWS, OFFLINE, ONLINE, SOURCES, TOTAL, countLine, sourcesFor, type InputType } from "../data/sources";
import { getState, setState, useStore, type Selected } from "../lib/store";
import { useMedia, useReducedMotion } from "../lib/motion";
import { Ln } from "../motion/Ln";
import { draw, play, pop, reduced } from "../motion/play";
import { onReveal } from "../motion/reveal";
import { EASE_OUT } from "../motion/springs";
import { disarm, useArm } from "../motion/useArm";
import { Segmented } from "../ui/Segmented";
import { TypeTile } from "../ui/Tile";
import { Margin } from "./Margin";
import { typeInfo } from "../data/types";

// the chips share one row, so the longest name gets the short form the app's cards use
const CHIP_NAME: Partial<Record<InputType, string>> = { crypto: "Crypto" };
const SITE_GROUPS = ["Developer", "Social", "Creative", "Gaming", "Entertainment", "Support", "Wiki", "Maps"];
const THROWAWAY = SOURCES.find((s) => s.id === "disposable")?.description.match(/\d+/)?.[0];

const DEPTH_TEXT: Record<1 | 2 | 3, { title: string; body: string }> = {
  1: { title: "Only what you search.", body: "Every source looks at the thing you typed, and stops there. Expand any result by hand to go further." },
  2: {
    title: "One hop further.",
    body: "Emails, domains, IP addresses and wallets that turn up are searched as well, unless they are only guesses, and so are usernames and accounts once they are confirmed. Takes longer, finds more.",
  },
  3: { title: "Two hops further.", body: "Follows the leads of the leads. Slow, noisy, and best saved for when the first two levels came back thin." },
};

const DEMO = "ada.quill@example.com";

/**
 * Type something to see what Vantage would ask. Once, if nobody has touched the
 * section, it types an example by itself: the matrix lights Username, then
 * Email takes over when the address is whole. Any touch ends it at once.
 */
function Detect({ ready, section, onDemo }: { ready: boolean; section: RefObject<HTMLElement | null>; onDemo: (on: boolean) => void }) {
  const id = useId();
  const [value, setValue] = useState("");
  const [demo, setDemo] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const shown = useRef(false);
  const stop = useRef(() => {});

  // a touch anywhere in the section, before or during the demo, means the visitor has the controls
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const touch = () => {
      touched.current = true;
      stop.current();
    };
    el.addEventListener("pointerdown", touch, true);
    el.addEventListener("keydown", touch, true);
    el.addEventListener("focusin", touch, true);
    return () => {
      el.removeEventListener("pointerdown", touch, true);
      el.removeEventListener("keydown", touch, true);
      el.removeEventListener("focusin", touch, true);
    };
  }, [section]);

  useEffect(() => {
    const el = box.current;
    if (!ready || !el || reduced() || shown.current) return;
    const timers: number[] = [];
    let dead = false;
    const unwatch = onReveal(el, { rootMargin: "0px", threshold: 0.6, dwell: 150 }, () => {
      if (touched.current || shown.current || getState().selected !== "all") return;
      shown.current = true;
      void import("./choreo").then(({ typeExample }) => {
        if (dead || touched.current) return;
        setDemo(true);
        onDemo(true);
        stop.current = typeExample(DEMO, 500, {
          type: setValue,
          pick: (v) => setState({ selected: detectKind(v) as InputType }),
          end: () => {
            stop.current = () => {};
            setValue(DEMO);
            setDemo(false);
            setState({ selected: "email" });
            timers.push(window.setTimeout(() => onDemo(false), 600));
          },
        });
      });
    });
    return () => {
      dead = true;
      unwatch();
      stop.current();
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [ready, onDemo]);

  return (
    <div className="detect" ref={box}>
      <label className="detect-label" htmlFor={id}>
        Type something to see what Vantage would ask
      </label>
      <input
        id={id}
        className={cn("field", value && detectKind(value) !== "name" && "ident")}
        data-demo={demo || undefined}
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          setState({ selected: v.trim() ? (detectKind(v) as InputType) : "all" });
        }}
        onFocus={(e) => {
          // the example is easy to replace: focusing it selects it (after the demo has set it whole)
          const input = e.target;
          if (shown.current) requestAnimationFrame(() => input.value === DEMO && document.activeElement === input && input.select());
        }}
        placeholder="Try ada.quill@example.com"
        spellCheck={false}
        autoComplete="off"
        aria-describedby={`${id}-help`}
      />
      <p className="small detect-help" id={`${id}-help`}>
        Nothing you type here leaves this page.
      </p>
    </div>
  );
}

function Chips({ selected }: { selected: Selected }) {
  return (
    <Segmented
      role="radiogroup"
      label="Kind of input"
      className="chips"
      value={selected}
      onChange={(v) => setState({ selected: v })}
      options={[
        { value: "all" as Selected, label: <ChipLabel name="All" count={TOTAL} />, name: `All, ${TOTAL} sources` },
        ...INPUT_TYPES.map((t) => ({
          value: t as Selected,
          label: <ChipLabel type={t} name={CHIP_NAME[t] ?? typeInfo(t).one} count={COUNT[t]} />,
          name: `${typeInfo(t).one}, ${COUNT[t]} ${COUNT[t] === 1 ? "source" : "sources"}`,
        })),
      ]}
    />
  );
}

function ChipLabel({ type, name, count }: { type?: InputType; name: string; count: number }) {
  const I = type ? typeInfo(type).icon : null;
  return (
    <>
      {I && <I size={15} aria-hidden />}
      <span>{name}</span>
      <span className="chip-n tab">{count}</span>
    </>
  );
}

// the column heads are narrow: one short word each
const COL_NAME: Record<InputType, string> = {
  username: "Username",
  email: "Email",
  domain: "Domain",
  ip: "IP",
  phone: "Phone",
  crypto: "Crypto",
  discord: "Discord",
  name: "Name",
};

/** Where a column's wire runs through this row: from the first source that takes the type to the last. */
const SPAN: Record<InputType, [number, number]> = Object.fromEntries(
  INPUT_TYPES.map((t) => {
    const rows = MATRIX_ROWS.flatMap((s, i) => (s.accepts.includes(t) ? [i] : []));
    return [t, [rows[0], rows[rows.length - 1]]];
  }),
) as Record<InputType, [number, number]>;

// The matrix assembles once as it comes into view: the heads pop, then each
// column's wire runs down while its sources answer in turn, a mint wave. Times
// in ms from the start; the keyframes are in sections.css.
const COL_START = (c: number) => 160 + 60 * c;
const ROW_STEP = 30;
const jointAt = (row: number, c: number) => {
  const t = INPUT_TYPES[c];
  return COL_START(c) + ROW_STEP * (row - SPAN[t][0]) + 60;
};
/** the whole wave, with the last joint settled */
const WAVE_END = Math.max(...INPUT_TYPES.map((t, c) => jointAt(SPAN[t][1], c))) + 700;

function Matrix({ selected, onAssembled }: { selected: Selected; onAssembled: () => void }) {
  const reduce = useReducedMotion();
  const table = useRef<HTMLTableElement>(null);
  const signal = useRef<HTMLSpanElement>(null);
  const body = useRef<HTMLTableSectionElement>(null);
  const tops = useRef(new Map<string, number>());
  // picking a kind floats the sources that take it to the top, in their own order
  const rows = selected === "all" ? MATRIX_ROWS : [...sourcesFor(selected), ...MATRIX_ROWS.filter((s) => !s.accepts.includes(selected))];
  const sorted = selected !== "all";
  const armed = useArm(table);
  const assembled = useRef(onAssembled);
  assembled.current = onAssembled;

  useEffect(() => {
    const el = table.current;
    if (!el) return;
    if (!armed) {
      assembled.current();
      return;
    }
    let done = 0;
    // the table is tall: the wave waits until its first rows are well on screen, so it is seen
    const stop = onReveal(el, { rootMargin: "0px 0px -40% 0px", dwell: 150 }, () => {
      disarm(el);
      el.setAttribute("data-in", "");
      const end = el.hasAttribute("data-sorted") ? 160 + ROW_STEP * MATRIX_ROWS.length + 700 : WAVE_END;
      done = window.setTimeout(() => {
        // the wave has played: no animation stays on the cells, so a re-sort never replays it
        el.setAttribute("data-done", "");
        assembled.current();
      }, end);
    });
    return () => {
      stop();
      window.clearTimeout(done);
    };
  }, [armed]);

  // each row glides from where it was to where it is now, the rows in their new order one after another
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const next = new Map<string, number>();
    [...el.querySelectorAll<HTMLTableRowElement>("tr[data-id]")].forEach((tr, i) => {
      const id = tr.dataset.id!;
      const top = tr.offsetTop;
      next.set(id, top);
      const was = tops.current.get(id);
      if (!reduce && was != null && was !== top) {
        play(tr, [{ transform: `translateY(${was - top}px)` }, { transform: "translateY(0)" }], { duration: 420, delay: i * 16, easing: EASE_OUT });
      }
    });
    tops.current = next;

    // a signal runs down the chosen column, from its head to the last source that takes it
    const t = table.current;
    const sig = signal.current;
    if (!sorted || !t || !sig || !t.hasAttribute("data-done")) return;
    const c = INPUT_TYPES.indexOf(selected);
    const head = t.tHead?.rows[0]?.cells[c + 1];
    const lit = sourcesFor(selected).length;
    const last = el.querySelectorAll<HTMLTableRowElement>("tr[data-id]")[lit - 1];
    if (!head || !last) return;
    const x = t.offsetLeft + head.offsetLeft + head.offsetWidth / 2 - 3;
    const y0 = t.offsetTop + head.offsetTop + head.offsetHeight - 3;
    const y1 = t.offsetTop + last.offsetTop + last.offsetHeight / 2 - 3;
    const ms = 360 + 12 * lit;
    play(sig, [{ transform: `translate(${x}px, ${y0}px)` }, { transform: `translate(${x}px, ${y1}px)` }], { duration: ms, easing: EASE_OUT, fill: "none" });
    play(sig, [{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: ms, fill: "none" });
  }, [selected, reduce, sorted]);

  // each column's joints light from the top down
  const order = new Map<string, number>();
  for (const t of INPUT_TYPES) MATRIX_ROWS.filter((s) => s.accepts.includes(t)).forEach((s, i) => order.set(`${s.id}:${t}`, i));
  return (
    <div className="mx-wrap">
      <span className="mx-signal" ref={signal} aria-hidden />
      <table className="mx" data-sel={selected} data-sorted={sorted || undefined} ref={table}>
        <caption className="sr-only">Which of the {TOTAL} sources answer for each kind of input</caption>
        <thead>
          <tr>
            <th scope="col" className="mx-src">
              <span className="sr-only">Source</span>
            </th>
            {INPUT_TYPES.map((t, c) => (
              <th key={t} scope="col" className="mx-col" data-on={selected === t || undefined} style={{ "--i": c } as CSSProperties}>
                <span className="mx-head">
                  <TypeTile type={t} size={28} state={selected === t ? "selected" : "idle"} className="tt-bevel" />
                  <span className="mx-word" aria-hidden>
                    {COL_NAME[t]}
                  </span>
                  <span className="mx-n tab" aria-hidden>
                    {COUNT[t]}
                  </span>
                  <span className="sr-only">{typeInfo(t).one}</span>
                </span>
              </th>
            ))}
            <th scope="col" className="mx-what small">
              What it gives back
            </th>
          </tr>
        </thead>
        <tbody ref={body}>
          {rows.map((s, r) => {
            const dim = selected !== "all" && !s.accepts.includes(selected);
            const at = MATRIX_ROWS.indexOf(s);
            return (
              <tr key={s.id} data-id={s.id} data-dim={dim || undefined}>
                <th scope="row" className="mx-src">
                  <span className="mx-name">{s.name}</span>
                  {!s.network && <span className="mx-off">Runs offline</span>}
                  <span className="mx-desc">{s.description}</span>
                </th>
                {INPUT_TYPES.map((t, i) => {
                  const takes = s.accepts.includes(t);
                  const right = takes && s.accepts.includes(INPUT_TYPES[i + 1] ?? "");
                  const left = takes && i > 0 && s.accepts.includes(INPUT_TYPES[i - 1]);
                  const [first, last] = SPAN[t];
                  // the column's wire, drawn only while the rows stand in their own order
                  const run = sorted || first === last || at < first || at > last ? undefined : at === first ? "start" : at === last ? "end" : "mid";
                  // when the wave reaches this cell: its stretch of wire, its joint, and the link to the next column
                  const tj = sorted ? 160 + ROW_STEP * r : jointAt(at, i);
                  const pair = sorted ? tj : right ? Math.max(tj, jointAt(at, i + 1)) : left ? Math.max(tj, jointAt(at, i - 1)) : 0;
                  const tl = pair + (left && !right ? 100 : 40);
                  const time = { "--t": `${COL_START(i) + ROW_STEP * (at - first)}ms`, "--tj": `${tj}ms`, "--tl": `${tl}ms` } as CSSProperties;
                  return (
                    <td
                      key={t}
                      className="mx-cell"
                      data-link={right ? "right" : left ? "left" : undefined}
                      data-run={run}
                      data-on={selected === t || undefined}
                      style={time}
                    >
                      {takes && (
                        <>
                          <span className="mx-j" data-lit={selected === t || undefined} style={{ "--d": order.get(`${s.id}:${t}`) } as CSSProperties} aria-hidden />
                          <span className="sr-only">Takes {typeInfo(t).one.toLowerCase()}</span>
                        </>
                      )}
                    </td>
                  );
                })}
                <td className="mx-what small">
                  <span className="mx-what-in" title={s.description}>
                    {s.description}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const MINI_PITCH = 18;
const MINI_ROW = 10;

/** Phones: the matrix's stepped diagonal in miniature (5px joints, 18px pitch), with the chosen column lit. */
function MiniMatrix({ selected, onAssembled }: { selected: Selected; onAssembled: () => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const armed = useArm(svg);
  const assembled = useRef(onAssembled);
  assembled.current = onAssembled;
  // the joints pop in row by row as it comes into view
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    if (!armed) {
      assembled.current();
      return;
    }
    let done = 0;
    const stop = onReveal(el, { dwell: 150 }, () => {
      disarm(el);
      el.querySelectorAll<SVGRectElement>(".mx-mini-j").forEach((j) => pop(j, Number(j.dataset.r) * 12));
      done = window.setTimeout(() => assembled.current(), MATRIX_ROWS.length * 12 + 560);
    });
    return () => {
      stop();
      window.clearTimeout(done);
    };
  }, [armed]);
  const x = (i: number) => i * MINI_PITCH + MINI_PITCH / 2;
  const y = (r: number) => r * MINI_ROW + MINI_ROW / 2;
  const col = selected === "all" ? -1 : INPUT_TYPES.indexOf(selected);
  return (
    <svg className="mx-mini" viewBox={`0 0 ${INPUT_TYPES.length * MINI_PITCH} ${MATRIX_ROWS.length * MINI_ROW}`} aria-hidden ref={svg}>
      {/* one band that slides to the chosen column */}
      <rect
        className="mx-mini-band"
        data-on={col >= 0 || undefined}
        x={2}
        y={0}
        width={MINI_PITCH - 4}
        height={MATRIX_ROWS.length * MINI_ROW}
        rx={3}
        style={{ transform: `translateX(${Math.max(0, col) * MINI_PITCH}px)` }}
      />
      {INPUT_TYPES.map((t, i) => {
        const [first, last] = SPAN[t];
        return first === last ? null : <line key={t} className="mx-mini-wire" x1={x(i)} y1={y(first)} x2={x(i)} y2={y(last)} />;
      })}
      {MATRIX_ROWS.map((s, r) =>
        INPUT_TYPES.map((t, i) =>
          s.accepts.includes(t) && s.accepts.includes(INPUT_TYPES[i + 1] ?? "") ? (
            <line key={`${s.id}-${t}`} className="mx-mini-wire" x1={x(i)} y1={y(r)} x2={x(i + 1)} y2={y(r)} />
          ) : null,
        ),
      )}
      {MATRIX_ROWS.map((s, r) =>
        INPUT_TYPES.map((t, i) =>
          s.accepts.includes(t) ? (
            <rect
              key={`${s.id}:${t}`}
              className="mx-mini-j"
              data-lit={i === col || undefined}
              data-r={r}
              style={{ "--r": r } as CSSProperties}
              x={x(i) - 2.5}
              y={y(r) - 2.5}
              width={5}
              height={5}
              rx={1.3}
            />
          ) : null,
        ),
      )}
    </svg>
  );
}

/** Phones: the miniature matrix, then the list for the chosen kind. */
function Compact({ selected, onAssembled }: { selected: Selected; onAssembled: () => void }) {
  const list = selected === "all" ? [...MATRIX_ROWS, ...FOLLOW_ONLY] : sourcesFor(selected);
  return (
    <div className="mx-compact">
      <MiniMatrix selected={selected} onAssembled={onAssembled} />
      <ul className="src-list">
        {list.map((s) => (
          <li key={s.id}>
            <span className="mx-name">{s.name}</span>
            {!s.network && <span className="mx-off">Runs offline</span>}
            <span className="small">{s.description}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The seed and its rings of leads; the rings a search follows are lit (ported from the app's settings). */
function DepthDiagram({ depth }: { depth: 1 | 2 | 3 }) {
  const svg = useRef<SVGSVGElement>(null);
  const was = useRef(depth);
  const armed = useArm(svg);
  const rings = [5, 7, 9];
  const W = 500;
  const cy = 34;

  // a lit ring's spokes draw out from the axis, one after another, and its joints pop lit after them
  const light = (r: number, delay: number) => {
    const g = svg.current?.querySelectorAll(".depth-ring")[r];
    g?.querySelectorAll(".depth-lit").forEach((l, i) => draw(l, delay + i * 12, 260));
    g?.querySelectorAll(".depth-j").forEach((j, i) => pop(j, delay + 200 + i * 12, 0.55));
  };

  // the first time it is seen: the axis draws, the seed pops, the first ring lights
  useEffect(() => {
    const el = svg.current;
    if (!armed || !el) return;
    return onReveal(el, { rootMargin: "0px", threshold: 0.5, dwell: 150 }, () => {
      disarm(el);
      draw(el.querySelector(".depth-axis"), 0, 400);
      pop(el.querySelector(".depth-seed"), 120);
      for (let r = 0; r < depth; r++) light(r, 260 + r * 140);
    });
    // the depth at the moment it is seen is the one drawn, so depth is not a dependency
  }, [armed]);

  // more depth: each newly lit ring in turn; less: the unlit rings cool from the outside in (CSS)
  useLayoutEffect(() => {
    const from = was.current;
    was.current = depth;
    if (from === depth) return;
    disarm(svg.current);
    for (let r = from; r < depth; r++) light(r, (r - from) * 140);
  }, [depth]);

  return (
    <svg viewBox={`0 0 ${W} 68`} className="depth-svg" aria-hidden ref={svg}>
      <line x1={44} y1={cy} x2={W - 30} y2={cy} className="depth-axis draw" pathLength={1} />
      {rings.map((n, r) => {
        const x0 = 118 + r * 150;
        const lit = r < depth;
        const spokes = Array.from({ length: n }, (_, i) => cy + (i - (n - 1) / 2) * 7.2);
        return (
          <g key={r} data-lit={lit || undefined} className="depth-ring" style={{ "--cool": `${Math.max(0, was.current - 1 - r) * 60}ms` } as CSSProperties}>
            {spokes.map((y, i) => (
              <line key={`l${i}`} x1={x0 - 46} y1={cy} x2={x0 + 2} y2={y} className="depth-spoke" />
            ))}
            {spokes.map((y, i) => (
              <line key={`m${i}`} x1={x0 - 46} y1={cy} x2={x0 + 2} y2={y} className="depth-lit draw" pathLength={1} />
            ))}
            {spokes.map((y, i) => (
              <rect key={`j${i}`} x={x0} y={y - 2.5} width={5} height={5} rx={1.4} className="depth-j" />
            ))}
          </g>
        );
      })}
      <rect x={36} y={cy - 8} width={16} height={16} rx={4.5} className="depth-seed" />
    </svg>
  );
}

function Depth() {
  const [depth, setDepth] = useState<"1" | "2" | "3">("1");
  const d = Number(depth) as 1 | 2 | 3;
  return (
    <div className="depth">
      <h3 className="h3">How far it goes on its own</h3>
      <div className="depth-row">
        <span className="small">Depth</span>
        <Segmented
          role="radiogroup"
          label="Depth"
          size="sm"
          value={depth}
          onChange={setDepth}
          options={[
            { value: "1", label: "1" },
            { value: "2", label: "2" },
            { value: "3", label: "3" },
          ]}
        />
      </div>
      <div className="depth-panel">
        <DepthDiagram depth={d} />
        <p className="body depth-text" aria-live="polite">
          <b>{DEPTH_TEXT[d].title}</b> {DEPTH_TEXT[d].body}
        </p>
      </div>
    </div>
  );
}

function Sites() {
  return (
    <details className="sites">
      <summary>See the {sites.length} sites the username footprint checks</summary>
      <h3 className="sr-only">The sites the username footprint checks</h3>
      <div className="sites-cols">
        {SITE_GROUPS.map((g) => {
          const names = sites.filter((s) => s.category === g).map((s) => s.name);
          return names.length ? (
            <div key={g} className="sites-group">
              <h4 className="h4">{g}</h4>
              <p className="small">{names.join(", ")}</p>
            </div>
          ) : null;
        })}
      </div>
    </details>
  );
}

export function Sources() {
  const selected = useStore((s) => s.selected);
  const chipFocus = useStore((s) => s.chipFocus);
  const section = useRef<HTMLElement>(null);
  const phone = useMedia("(max-width: 639px)");
  const [assembled, setAssembled] = useState(false);
  const onAssembled = useCallback(() => setAssembled(true), []);
  // the count line stays quiet while the demo types, so a screen reader hears only where it ends
  const [quiet, setQuiet] = useState(false);

  // the hero's "See which ones" hands focus to the chosen chip
  useEffect(() => {
    if (!chipFocus) return;
    section.current?.querySelector<HTMLElement>('.chips [aria-checked="true"]')?.focus({ preventScroll: true });
  }, [chipFocus]);

  const followOnly = FOLLOW_ONLY.length
    ? ` ${FOLLOW_ONLY.map((s) => s.name).join(" and ")} ${FOLLOW_ONLY.length === 1 ? "has no column: it runs" : "have no column: they run"} on what another source found.`
    : "";
  const line =
    selected === "all"
      ? `${TOTAL} sources work without an API key: ${ONLINE} reach the network and ${OFFLINE} work offline, from the input alone. ${KEYED} more use a key for one of ${KEY_SERVICES} services, which you add in Settings.`
      : countLine(selected);

  return (
    <section className="sec" id="sources" aria-labelledby="sources-title" ref={section}>
      <div className="wrap split">
        <Margin
          id="sources"
          title={
            <>
              <Ln>{TOTAL} sources, no key needed.</Ln> <Ln i={1}>{KEYED} more with one.</Ln>
            </>
          }
          lead="Vantage works out what you typed from its shape and asks only the sources that can answer for it, all at once. Each one reports as soon as it answers, so nothing waits on the slowest."
        >
          <Detect ready={assembled} section={section} onDemo={setQuiet} />
        </Margin>
        <div className="split-inst">
          <Chips selected={selected} />
          <p className="count-line" aria-live={quiet ? "off" : "polite"}>
            <span key={line} className="count-swap">
              {line}
            </span>
          </p>
          {phone ? <Compact selected={selected} onAssembled={onAssembled} /> : <Matrix selected={selected} onAssembled={onAssembled} />}
          <div className="src-row">
            <Depth />
          </div>
          <Sites />
          <p className="small src-foot">
            Turn any source on or off in the app, in Settings under Sources. Phone parsing, Discord ID decoding, name guesses, paste site search links, the check against{" "}
            {THROWAWAY} throwaway inbox services and the check against the bundled sanctions and scam lists run offline. Settings, under API keys, lists the {KEYED} that
            need a key and where to get each one.{followOnly}
          </p>
        </div>
      </div>
    </section>
  );
}
