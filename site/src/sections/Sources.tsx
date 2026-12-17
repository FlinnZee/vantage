// 22 sources: which ones answer for each kind of input. Type something and the
// matrix lights the column Vantage would ask; the hero's probe selects here too.

import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { detectKind } from "@app/lib/detect";
import { TYPE_META } from "@app/lib/entity";
import { cn } from "@app/lib/cn";
import sites from "../data/sites.json";
import { COUNT, INPUT_TYPES, MATRIX_ROWS, OFFLINE, ONLINE, SOURCES, TOTAL, countLine, sourcesFor, type InputType } from "../data/sources";
import { setState, useStore, type Selected } from "../lib/store";
import { useMedia } from "../lib/motion";
import { Figure } from "../ui/Figure";
import { Segmented } from "../ui/Segmented";
import { TypeTile } from "../ui/Tile";
import { Margin } from "./Margin";

// the chips share one row, so the longest name gets the short form the app's cards use
const CHIP_NAME: Partial<Record<InputType, string>> = { crypto: "Crypto" };
const SITE_GROUPS = ["Developer", "Social", "Creative", "Gaming", "Entertainment", "Support", "Wiki", "Maps"];
const THROWAWAY = SOURCES.find((s) => s.id === "disposable")?.description.match(/\d+/)?.[0];

const DEPTH_TEXT: Record<1 | 2 | 3, { title: string; body: string }> = {
  1: { title: "Only what you search.", body: "Every source looks at the thing you typed, and stops there. Expand any result by hand to go further." },
  2: { title: "One hop further.", body: "Confirmed emails, domains, IP addresses and wallets that turn up are searched as well. Takes longer, finds more." },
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
        placeholder="Try ada.quill@example.com or 203.0.113.42"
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
          label: <ChipLabel type={t} name={CHIP_NAME[t] ?? TYPE_META[t].one} count={COUNT[t]} />,
          name: `${TYPE_META[t].one}, ${COUNT[t]} ${COUNT[t] === 1 ? "source" : "sources"}`,
        })),
      ]}
    />
  );
}

function ChipLabel({ type, name, count }: { type?: InputType; name: string; count: number }) {
  const I = type ? TYPE_META[type].icon : null;
  return (
    <>
      {I && <I size={15} aria-hidden />}
      <span>{name}</span>
      <span className="chip-n tab">{count}</span>
    </>
  );
}

function Matrix({ selected }: { selected: Selected }) {
  // each column's joints light from the top down
  const order = new Map<string, number>();
  for (const t of INPUT_TYPES) MATRIX_ROWS.filter((s) => s.accepts.includes(t)).forEach((s, i) => order.set(`${s.id}:${t}`, i));
  return (
    <table className="mx" data-sel={selected}>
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
                <span className="mx-n tab" aria-hidden>
                  {COUNT[t]}
                </span>
                <span className="sr-only">{TYPE_META[t].one}</span>
              </span>
            </th>
          ))}
          <th scope="col" className="mx-what small">
            What it gives back
          </th>
        </tr>
      </thead>
      <tbody>
        {MATRIX_ROWS.map((s) => {
          const dim = selected !== "all" && !s.accepts.includes(selected);
          return (
            <tr key={s.id} data-dim={dim || undefined}>
              <th scope="row" className="mx-src">
                <span className="mx-name">{s.name}</span>
                {!s.network && <span className="mx-off">Runs offline</span>}
                <span className="mx-desc">{s.description}</span>
              </th>
              {INPUT_TYPES.map((t, i) => {
                const takes = s.accepts.includes(t);
                const right = takes && s.accepts.includes(INPUT_TYPES[i + 1] ?? "");
                const left = takes && i > 0 && s.accepts.includes(INPUT_TYPES[i - 1]);
                return (
                  <td key={t} className="mx-cell" data-link={right ? "right" : left ? "left" : undefined} data-on={selected === t || undefined}>
                    {takes && (
                      <>
                        <span className="mx-j" data-lit={selected === t || undefined} style={{ "--d": order.get(`${s.id}:${t}`) } as CSSProperties} aria-hidden />
                        <span className="sr-only">Takes {TYPE_META[t].one.toLowerCase()}</span>
                      </>
                    )}
                  </td>
                );
              })}
              <td className="mx-what small">{s.description}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Phones: the diagonal as a small picture, then the list for the chosen kind. */
function Compact({ selected }: { selected: Selected }) {
  const list = selected === "all" ? MATRIX_ROWS : sourcesFor(selected);
  return (
    <div className="mx-compact">
      <svg className="mx-mini" viewBox={`0 0 ${INPUT_TYPES.length * 18} ${MATRIX_ROWS.length * 9}`} aria-hidden>
        {INPUT_TYPES.map((t, c) => (
          <rect key={t} className="mx-mini-col" data-on={selected === t || undefined} x={c * 18 + 2} y={0} width={14} height={MATRIX_ROWS.length * 9} rx={3} />
        ))}
        {MATRIX_ROWS.map((s, r) =>
          INPUT_TYPES.map((t, c) =>
            s.accepts.includes(t) ? (
              <rect key={`${s.id}${t}`} className="mx-mini-j" data-on={selected === t || undefined} x={c * 18 + 6.5} y={r * 9 + 2} width={5} height={5} rx={1.2} />
            ) : null,
          ),
        )}
      </svg>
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
      <summary>
        See the {sites.length} sites the username footprint checks
      </summary>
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

  const line =
    selected === "all" ? `${TOTAL} sources in all. ${ONLINE} reach the network and ${OFFLINE} work offline, from the input alone.` : countLine(selected);

  return (
    <section className="sec" id="sources" aria-labelledby="sources-title" ref={section}>
      <div className="wrap split">
        <Margin
          id="sources"
          title={`${TOTAL} sources. No accounts, no API keys.`}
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
            <Figure name="search" width="min(100vw - 64px, 480px)" className="src-fig" />
          </div>
          <Sites />
          <p className="small src-foot">
            Turn any source on or off in the app, in Settings under Sources. Phone parsing, Discord ID decoding, name guesses and the check against {THROWAWAY} throwaway inbox
            services run offline.
          </p>
        </div>
      </div>
    </section>
  );
}
