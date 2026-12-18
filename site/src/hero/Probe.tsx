// The search pill under the board. During the run it types the demo input;
// afterwards it is a probe: type anything and it says what Vantage would read it
// as, and how many sources would answer. Nothing typed here leaves the page.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { MagnifyingGlass } from "@phosphor-icons/react";
import { detectKind, validate } from "@app/lib/detect";
import { cn } from "@app/lib/cn";
import { ARTICLE_NAME, COUNT, offlineOnly, type InputType } from "../data/sources";
import type { Preset } from "../data/layouts";
import { T, TYPED } from "../data/script";
import { Kbd } from "../ui/Kbd";
import type { RunState } from "./run";
import { typeInfo } from "../data/types";
import { EASE_OUT, hold, play } from "./springs";

const DEMO_VALUES = new Set(["ada-quill", "ada quill", "ada.quill@example.com", "quill.example", "203.0.113.42"]);

const VERB: Partial<Record<InputType, string>> = {
  phone: "read it",
  discord: "decode it",
  name: "build username guesses from it",
};

const IDLE_HELP = "Nothing you type here is looked up.";
const SEARCH_PLACEHOLDER = "Search an email, username, name, phone, domain, IP, wallet or Discord ID";

/** What the helper says about a probe value. */
export function readout(value: string): { type: InputType; text: string } | null {
  const v = value.trim();
  if (!v) return null;
  const type = detectKind(v) as InputType;
  if (DEMO_VALUES.has(v.toLowerCase())) return { type, text: "That is part of the demo case on this board." };
  const n = COUNT[type];
  if (n === 0) return { type, text: `Reads as ${ARTICLE_NAME[type]}. In the app, only a source with an API key answers it. This page looks nothing up.` };
  const would = `${n} ${n === 1 ? "source" : "sources"} would ${VERB[type] ?? "answer it"}${offlineOnly(type) ? ", offline" : ""}`;
  return { type, text: `Reads as ${ARTICLE_NAME[type]}. In the app, ${would}. This page looks nothing up.` };
}

interface Props {
  p: Preset;
  s: RunState;
  onFocusDuringRun: () => void;
  onSee: (type: InputType) => void;
}

export function Probe({ p, s, onFocusDuringRun, onSee }: Props) {
  const done = s.phase === "done";
  const [query, setQuery] = useState("");
  const [spoken, setSpoken] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const pillRef = useRef<HTMLLabelElement>(null);
  const help = useRef<HTMLDivElement>(null);
  const read = done ? readout(query) : null;
  const typed = done ? "" : TYPED.slice(0, s.typed);
  const kind: InputType | null = done ? (read?.type ?? null) : s.typed >= T.detectAfter ? "username" : null;
  const valid = done ? !!read && !validate(read.type, query) : s.typed >= T.detectAfter;
  const KindIcon = kind ? typeInfo(kind).icon : null;

  // the screen reader hears the reading once typing pauses
  useEffect(() => {
    const id = window.setTimeout(() => setSpoken(read ? read.text : query ? "" : IDLE_HELP), 400);
    return () => window.clearTimeout(id);
  }, [read?.text, query]);

  // while the hub assembles, the pill and the line under it rise into place
  const assembling = s.phase === "assemble" && !s.instant;
  useLayoutEffect(() => {
    if (!assembling) return;
    for (const el of [pillRef.current, help.current]) {
      hold(play(el, [{ translate: "0 10px", opacity: 0 }, { translate: "0 0", opacity: 1 }], { duration: 500, delay: 120, easing: EASE_OUT }));
    }
  }, [assembling]);

  // a replay starts from an empty probe
  useEffect(() => {
    if (!done) setQuery("");
  }, [done]);

  const pill = { left: p.pill.x, top: p.pill.y, width: p.pill.w, height: p.pill.h } as CSSProperties;

  return (
    <>
      <label ref={pillRef} className="hb-pill" style={pill} data-valid={valid || undefined} data-run={!done || undefined}>
        <MagnifyingGlass size={18} className="hb-pill-lens" aria-hidden />
        <span className="hb-pill-field">
          <input
            ref={input}
            className={cn("hb-input", (done ? query && read?.type !== "name" : typed) && "ident")}
            value={done ? query : typed}
            readOnly={!done}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => !done && onFocusDuringRun()}
            onKeyDown={(e) => {
              if (e.key === "Enter" && read) {
                e.preventDefault();
                onSee(read.type);
              }
              if (e.key === "Escape") setQuery("");
            }}
            placeholder={done ? (p.name === "mobile" ? "Try an email, a domain, an IP" : "Try your own: an email, a domain, an IP") : SEARCH_PLACEHOLDER}
            aria-label="Try an input: Vantage says what it reads it as. Nothing is looked up."
            aria-describedby="hb-help"
            spellCheck={false}
            autoComplete="off"
            enterKeyHint="go"
          />
          {!done && (
            <span className="hb-ghost" aria-hidden>
              {typed ? <span className="ident hb-ghost-text">{typed}</span> : null}
              {s.phase === "idle" || s.phase === "assemble" || s.phase === "typing" ? <span className="hb-caret" /> : null}
              {!typed && <span className="hb-ghost-ph">{SEARCH_PLACEHOLDER}</span>}
            </span>
          )}
        </span>
        <Kbd className={cn("hb-enter", valid && "hb-enter-on")} lit={s.pressed}>
          Enter
        </Kbd>
        <span className="hb-kind" aria-hidden>
          <span key={kind ?? "auto"} className="hb-kind-in">
            {KindIcon && <KindIcon size={14} />}
            {kind ? typeInfo(kind).one : "Auto"}
          </span>
        </span>
      </label>
      <div ref={help} className="hb-help" style={{ top: p.helperY }} id="hb-help">
        <span>{read ? read.text : IDLE_HELP}</span>
        {read && (
          <button type="button" className="tbtn hb-see" onClick={() => onSee(read.type)}>
            See which ones
          </button>
        )}
      </div>
      <span className="sr-only" aria-live="polite">
        {done ? spoken : ""}
      </span>
    </>
  );
}
