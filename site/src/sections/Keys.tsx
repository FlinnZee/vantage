// Keyboard first: the app's shortcuts, as keycaps. With the slab on screen,
// pressing a listed key lights its cap, and 1 to 5 switch the views above.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useSectionKeys } from "../lib/keys";
import { useMedia } from "../lib/motion";
import { setState, type ViewId } from "../lib/store";
import { SHOTS } from "../data/shots";
import { Figure } from "../ui/Figure";
import { Kbd } from "../ui/Kbd";
import { reduced } from "../motion/play";
import { onReveal, useReveal } from "../motion/reveal";
import { SecHead } from "./SecHead";

interface Binding {
  keys: ReactNode[];
  /** plain keys that light this row when pressed */
  match?: string[];
  text: string;
}

// Once, if no key has been pressed yet, a hand plays the shortcuts on the caps
// (choreo.ts). It only lights the caps; nothing on the page switches.
let pressed = false;

const PLUS = <span className="keys-join">and</span>;

const COLUMNS: { title: string; rows: Binding[] }[] = [
  {
    title: "Anywhere",
    rows: [
      { keys: ["Ctrl", "K"], match: ["ctrl+k"], text: "Search the case or run a command" },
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
  const note = useRef<HTMLParagraphElement>(null);
  const touch = useMedia("(hover: none) and (pointer: coarse)");
  const [lit, setLit] = useState<{ key: string; n: number } | null>(null);
  const timer = useRef(0);
  useReveal(note);

  // the tour, once, when half the keyboard is on screen; any real key or press ends it
  useEffect(() => {
    const el = slab.current;
    if (!el || reduced()) return;
    const timers: number[] = [];
    const stop = () => {
      timers.forEach((t) => window.clearTimeout(t));
      timers.length = 0;
    };
    const real = () => {
      pressed = true;
      stop();
      window.removeEventListener("keydown", real, true);
      window.removeEventListener("pointerdown", real, true);
    };
    window.addEventListener("keydown", real, true);
    window.addEventListener("pointerdown", real, true);
    const unwatch = onReveal(el, { rootMargin: "0px", threshold: 0.5, dwell: 150 }, () =>
      import("./choreo").then(({ playKeys }) => {
        if (pressed) return;
        // the tour's presses count down from -1, so a real press (counting up) is never mistaken for one
        let n = 0;
        playKeys(400, (key) => setLit((l) => (key ? { key, n: --n } : l && l.n < 0 ? null : l)), (fn, ms) => timers.push(window.setTimeout(fn, ms)));
      }),
    );
    return () => {
      unwatch();
      stop();
      window.removeEventListener("keydown", real, true);
      window.removeEventListener("pointerdown", real, true);
    };
  }, []);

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
        <SecHead id="keys" title="Keyboard first">
          {touch ? "The things you do often have a key in the desktop app." : "The things you do often have a key. The number keys work on this page too."}
        </SecHead>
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
          {/* the palette shot rises once, and its note fades in beside it */}
          <p className="body keys-note rv-in" ref={note} data-rv>
            {SHOTS.palette.caption}
          </p>
          <Figure name="palette" width="min(100vw - 64px, 920px)" caption={false} className="keys-fig only-wide" rise />
          <Figure name="palette" width="100vw - 40px" crop={SHOTS.palette.mobile} caption={false} className="keys-fig only-narrow" rise />
        </div>
      </div>
    </section>
  );
}
