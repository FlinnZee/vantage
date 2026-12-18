// The sources: which ones answer for each kind of input. Type something and the
// matrix lights the column Vantage would ask; the hero's probe selects here too.

import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { detectKind } from "@app/lib/detect";
import { cn } from "@app/lib/cn";
import sites from "../data/sites.json";
import { COUNT, FOLLOW_ONLY, INPUT_TYPES, KEYED, KEY_SERVICES, MATRIX_ROWS, OFFLINE, ONLINE, SOURCES, TOTAL, countLine, sourcesFor, type InputType } from "../data/sources";
import { setState, useStore, type Selected } from "../lib/store";
import { useMedia, useReducedMotion } from "../lib/motion";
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

function Detect() {
  const id = useId();
  const [value, setValue] = useState("");
  return (
    <div className="detect">
      <label className="detect-label" htmlFor={id}>
        Type something to see what Vantage would ask
      </label>
      <input
        id={id}
        className={cn("field", value && detectKind(value) !== "name" && "ident")}
        value={value}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          setState({ selected: v.trim() ? (detectKind(v) as InputType) : "all" });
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

function Matrix({ selected }: { selected: Selected }) {
  const reduced = useReducedMotion();
  const body = useRef<HTMLTableSectionElement>(null);
  const tops = useRef(new Map<string, number>());
  // picking a kind floats the sources that take it to the top, in their own order
  const rows = selected === "all" ? MATRIX_ROWS : [...sourcesFor(selected), ...MATRIX_ROWS.filter((s) => !s.accepts.includes(selected))];
  const sorted = selected !== "all";

  // each row glides from where it was to where it is now
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const next = new Map<string, number>();
    for (const tr of el.querySelectorAll<HTMLTableRowElement>("tr[data-id]")) {
      const id = tr.dataset.id!;
      const top = tr.offsetTop;
      next.set(id, top);
      const was = tops.current.get(id);
      if (!reduced && was != null && was !== top) {
        tr.animate([{ transform: `translateY(${was - top}px)` }, { transform: "translateY(0)" }], { duration: 420, easing: "cubic-bezier(.16,1,.3,1)" });
      }
    }
    tops.current = next;
  }, [selected, reduced]);

  // each column's joints light from the top down
  const order = new Map<string, number>();
  for (const t of INPUT_TYPES) MATRIX_ROWS.filter((s) => s.accepts.includes(t)).forEach((s, i) => order.set(`${s.id}:${t}`, i));
  return (
    <table className="mx" data-sel={selected} data-sorted={sorted || undefined}>
      <caption className="sr-only">Which of the {TOTAL} sources answer for each kind of input</caption>
      <thead>
        <tr>
          <th scope="col" className="mx-src">
            <span className="sr-only">Source</span>
          </th>
          {INPUT_TYPES.map((t) => (
            <th key={t} scope="col" className="mx-col" data-on={selected === t || undefined}>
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
        {rows.map((s) => {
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
                return (
                  <td
                    key={t}
                    className="mx-cell"
                    data-link={right ? "right" : left ? "left" : undefined}
                    data-run={run}
                    data-on={selected === t || undefined}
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
  );
}

const MINI_PITCH = 18;
const MINI_ROW = 10;

/** Phones: the matrix's stepped diagonal in miniature (5px joints, 18px pitch), with the chosen column lit. */
function MiniMatrix({ selected }: { selected: Selected }) {
  const x = (i: number) => i * MINI_PITCH + MINI_PITCH / 2;
  const y = (r: number) => r * MINI_ROW + MINI_ROW / 2;
  const col = selected === "all" ? -1 : INPUT_TYPES.indexOf(selected);
  return (
    <svg className="mx-mini" viewBox={`0 0 ${INPUT_TYPES.length * MINI_PITCH} ${MATRIX_ROWS.length * MINI_ROW}`} aria-hidden>
      {col >= 0 && <rect className="mx-mini-band" x={col * MINI_PITCH + 2} y={0} width={MINI_PITCH - 4} height={MATRIX_ROWS.length * MINI_ROW} rx={3} />}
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
            <rect key={`${s.id}:${t}`} className="mx-mini-j" data-lit={i === col || undefined} x={x(i) - 2.5} y={y(r) - 2.5} width={5} height={5} rx={1.3} />
          ) : null,
        ),
      )}
    </svg>
  );
}

/** Phones: the miniature matrix, then the list for the chosen kind. */
function Compact({ selected }: { selected: Selected }) {
  const list = selected === "all" ? [...MATRIX_ROWS, ...FOLLOW_ONLY] : sourcesFor(selected);
  return (
    <div className="mx-compact">
      <MiniMatrix selected={selected} />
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
  const rings = [5, 7, 9];
  const W = 500;
  const cy = 34;
  return (
    <svg viewBox={`0 0 ${W} 68`} className="depth-svg" aria-hidden>
      <line x1={44} y1={cy} x2={W - 30} y2={cy} className="depth-axis" />
      {rings.map((n, r) => {
        const x0 = 118 + r * 150;
        const lit = r < depth;
        return (
          <g key={r} data-lit={lit || undefined} className="depth-ring">
            {Array.from({ length: n }, (_, i) => {
              const y = cy + (i - (n - 1) / 2) * 7.2;
              return <line key={`l${i}`} x1={x0 - 46} y1={cy} x2={x0 + 2} y2={y} className="depth-spoke" />;
            })}
            {Array.from({ length: n }, (_, i) => {
              const y = cy + (i - (n - 1) / 2) * 7.2;
              return <rect key={`j${i}`} x={x0} y={y - 2.5} width={5} height={5} rx={1.4} className="depth-j" />;
            })}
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
              <span className="h2-line">{TOTAL} sources, no key needed.</span> <span className="h2-line">{KEYED} more with one.</span>
            </>
          }
          lead="Vantage works out what you typed from its shape and asks only the sources that can answer for it, all at once. Each one reports as soon as it answers, so nothing waits on the slowest."
        >
          <Detect />
        </Margin>
        <div className="split-inst">
          <Chips selected={selected} />
          <p className="count-line" aria-live="polite">
            {line}
          </p>
          {phone ? <Compact selected={selected} /> : <Matrix selected={selected} />}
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
