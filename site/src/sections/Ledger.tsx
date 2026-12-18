// What leaves the computer, and how: four ruled columns. Once, as they come
// into view, each column's rule is drawn in turn, like one wire ruled across the
// ledger, and its items fade in under it.

import { useEffect, useRef, type CSSProperties } from "react";
import { useMedia } from "../lib/motion";
import { reduced } from "../motion/play";
import { onReveal } from "../motion/reveal";

const COLUMNS: { title: string; rows: string[] }[] = [
  {
    title: "Stays here",
    rows: [
      "Your cases, kept in the app's storage on this computer. Save a .vantage file to move one.",
      "Photos and documents you drop on the board. Their EXIF, GPS and authors are read in place.",
      "Where most IP addresses are: their country and network owner come from the database inside the app.",
      "API keys you add, kept in the system's credential store.",
      "Reports and exports, written where you save them.",
      "The launch token. A new one every time the app starts.",
    ],
  },
  {
    title: "Leaves by your route",
    rows: [
      "Each lookup, to the source that answers it.",
      "An API key, only to its own service, with the lookups that need it.",
      "Profile pictures, fetched by the engine, not the window.",
      "List updates, only when you ask for them in Settings, under Engine: the IP database from db-ip.com and the WhatsMyName site list.",
      "The update check: a request to api.github.com for the latest release, sent by the engine when the app starts and when you check in Settings. Turn off the check at start-up in Settings, under Updates.",
    ],
  },
  {
    title: "Leaves directly",
    rows: ["Links you open from a result. They open in your own browser, which does not use Vantage's proxy."],
  },
  {
    title: "Never",
    rows: ["An account.", "Telemetry.", "Analytics."],
  },
];

export function Ledger() {
  const cols = useRef<HTMLDivElement>(null);
  // side by side they are ruled as one; stacked, each column on its own
  const wide = useMedia("(min-width: 1024px)");
  useEffect(() => {
    const el = cols.current;
    if (!el) return;
    const columns = [...el.querySelectorAll<HTMLElement>(".ledger-col:not([data-in])")];
    const show = (c: HTMLElement, d: number) => {
      c.style.setProperty("--d", `${d}ms`);
      c.setAttribute("data-in", "");
    };
    if (reduced()) return columns.forEach((c) => show(c, 0));
    const opts = { rootMargin: "0px", threshold: 0.4, dwell: 150 };
    if (wide) return onReveal(el, opts, () => columns.forEach((c, i) => show(c, i * 150)));
    const stops = columns.map((c) => onReveal(c, opts, () => show(c, 0)));
    return () => stops.forEach((s) => s());
  }, [wide]);
  return (
    <div className="ledger">
      <h3 className="h3">What leaves your computer</h3>
      <div className="ledger-cols" ref={cols}>
        {COLUMNS.map((c) => (
          <div key={c.title} className="ledger-col" data-rv>
            <h4 className="h4">{c.title}</h4>
            <ul>
              {c.rows.map((r, j) => (
                <li key={r} style={{ "--j": j } as CSSProperties}>{r.includes(".vantage") ? withIdent(r, ".vantage") : r.includes("api.github.com") ? withIdent(r, "api.github.com") : r}</li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function withIdent(text: string, ident: string) {
  const [a, b] = text.split(ident);
  return (
    <>
      {a}
      <span className="ident">{ident}</span>
      {b}
    </>
  );
}
