// Keyboard first: the app's shortcuts, as keycaps. With the slab on screen,
// pressing a listed key lights its cap, and 1 to 5 switch the views above.

import { useRef, useState, type ReactNode } from "react";
import { useSectionKeys } from "../lib/keys";
import { useMedia } from "../lib/motion";
import { setState, type ViewId } from "../lib/store";
import { SHOTS } from "../data/shots";
import { Figure } from "../ui/Figure";
import { Kbd } from "../ui/Kbd";

interface Binding {
  keys: ReactNode[];
  /** plain keys that light this row when pressed */
  match?: string[];
  text: string;
}

const PLUS = <span className="keys-join">and</span>;

const COLUMNS: { title: string; rows: Binding[] }[] = [
  {
    title: "Anywhere",
    rows: [
      { keys: ["Ctrl", "K"], text: "Search the case or run a command" },
      { keys: ["1", <span className="keys-join">to</span>, "5"], match: ["1", "2", "3", "4", "5"], text: "Switch between the five views" },
      { keys: ["Ctrl", "N"], text: "New case" },
      { keys: ["Ctrl", ","], text: "Settings" },
      { keys: ["Ctrl", "B"], text: "Show or hide your cases" },
      { keys: ["Ctrl", "I"], text: "Show or hide the inspector" },
      { keys: ["Esc"], match: ["Escape"], text: "Clear the selection" },
    ],
  },
  {
    title: "On the board",
    rows: [
      { keys: ["/"], match: ["/"], text: "Add another seed" },
      { keys: ["E"], match: ["e", "E"], text: "Expand the selected result" },
      { keys: ["N"], match: ["n", "N"], text: "New note" },
      { keys: ["F"], match: ["f", "F"], text: "Fit everything" },
      { keys: ["+", PLUS, "−"], match: ["+", "=", "-"], text: "Zoom" },
      { keys: ["Ctrl", "A"], text: "Select all" },
      { keys: ["Delete"], match: ["Delete", "Backspace"], text: "Remove, with undo" },
      { keys: ["Ctrl", "C"], text: "Copy the value" },
    ],
  },
  {
    title: "Timeline and table",
    rows: [
      { keys: ["←", "→"], match: ["ArrowLeft", "ArrowRight"], text: "Step through events" },
      { keys: ["0", <span className="keys-join">or</span>, "F"], match: ["0", "f", "F"], text: "Fit the timeline" },
      { keys: ["Ctrl", <span className="keys-join">and scroll</span>], text: "Zoom the timeline" },
      { keys: ["↑", "↓"], match: ["ArrowUp", "ArrowDown"], text: "Move through table rows" },
    ],
  },
];

const VIEW_KEYS: Record<string, ViewId> = { "1": "board", "2": "profile", "3": "globe", "4": "timeline", "5": "table" };

export function Keys() {
  const slab = useRef<HTMLDivElement>(null);
  const touch = useMedia("(hover: none) and (pointer: coarse)");
  const [lit, setLit] = useState<{ key: string; n: number } | null>(null);
  const timer = useRef(0);

  useSectionKeys(slab, 0.3, (e) => {
    if (VIEW_KEYS[e.key]) setState({ view: VIEW_KEYS[e.key] });
    const listed = COLUMNS.some((c) => c.rows.some((r) => r.match?.includes(e.key)));
    if (!listed) return;
    window.clearTimeout(timer.current);
    setLit((l) => ({ key: e.key, n: (l?.n ?? 0) + 1 }));
    timer.current = window.setTimeout(() => setLit(null), 420);
  });

  return (
    <section className="sec" id="keys" aria-labelledby="keys-title">
      <div className="wrap">
        <div className="sec-head">
          <h2 className="h2" id="keys-title">
            Keyboard first
          </h2>
          <p className="lead">
            {touch ? "The things you do often have a key in the desktop app." : "The things you do often have a key. The number keys work on this page too."}
          </p>
        </div>
        <div className="keys-wide">
          <div className="keys" ref={slab}>
            {COLUMNS.map((c) => (
              <div key={c.title} className="keys-col">
                <h3 className="h4">{c.title}</h3>
                <dl>
                  {c.rows.map((r) => {
                    const on = !!lit && !!r.match?.includes(lit.key);
                    return (
                      <div key={r.text} className="keys-row">
                        <dt>
                          {r.keys.map((k, i) =>
                            typeof k === "string" ? (
                              <Kbd key={i} lit={on}>
                                {k}
                              </Kbd>
                            ) : (
                              <span key={i}>{k}</span>
                            ),
                          )}
                        </dt>
                        <dd>{r.text}</dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            ))}
          </div>
          <p className="body keys-note">{SHOTS.palette.caption}</p>
          <Figure name="palette" width="min(100vw - 64px, 920px)" caption={false} className="keys-fig only-wide" />
          <Figure name="palette" width="100vw - 40px" crop={SHOTS.palette.mobile} caption={false} className="keys-fig only-narrow" />
        </div>
      </div>
    </section>
  );
}
