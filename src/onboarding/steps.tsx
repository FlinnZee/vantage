// Copy and the small live pieces for each intro step.

import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { EyeSlash, HardDrives, MagicWand, ShieldCheck, type Icon } from "@phosphor-icons/react";
import type { Confidence, EntityType, Severity } from "../engine/types";
import { detectKind } from "../lib/detect";
import { CONFIDENCE_META, TYPE_META } from "../lib/entity";
import { cn } from "../lib/cn";
import { useApp } from "../store/app";
import { Segmented } from "../ui/controls";
import { ConfidenceBadge, Joint, SeverityPill } from "../ui/entity-bits";

export interface StepCopy {
  id: string;
  /** headline, one entry per line so each can rise from its own mask */
  title: string[];
  body: string;
}

export const STEPS: StepCopy[] = [
  {
    id: "welcome",
    title: ["Start with one", "thing you know."],
    body: "An email, a username, a phone number, a domain. Vantage asks every public source that can answer for it, all at once, and lays the answers out as a map you can follow, check and export.",
  },
  {
    id: "type",
    title: ["Type it the way", "you have it."],
    body: "Paste whatever you have. Vantage works out what it is and only asks the sources that can answer for it. If it reads your input wrong, pick the kind yourself.",
  },
  {
    id: "leads",
    title: ["Every result", "is a lead."],
    body: "Results pop out of the node that found them. Double-click a card, or the small square on its edge, to send it back through the engine and see where it goes.",
  },
  {
    id: "confidence",
    title: ["Know what is", "confirmed."],
    body: "Not every hit is a match. Each result says how it was established, so you can tell proof from a hunch before you rely on it.",
  },
  {
    id: "local",
    title: ["Your cases stay", "on this machine."],
    body: "Everything you find is saved in this app's own storage on this computer. Nothing is synced, and nothing needs an account.",
  },
  {
    id: "responsible",
    title: ["Use it", "responsibly."],
    body: "Vantage only reads public sources, but looking people up still has legal limits. Privacy laws such as the GDPR or Sri Lanka's Personal Data Protection Act, and the terms of the platforms you query, apply to what you collect and keep.",
  },
];

// ---------------------------------------------------------------- step 2: the typing hub

const DEMO_VALUE = "ada.quill@example.com";
const KINDS: EntityType[] = ["email", "username", "name", "phone", "domain", "ip", "crypto", "discord"];

export interface HubDemoState {
  text: string;
  kind: EntityType | null;
  done: boolean;
}

/** Types the demo address into the mini hub, holds it, clears it, and goes again. */
export function useHubDemo(active: boolean, reduceMotion: boolean): HubDemoState {
  const [text, setText] = useState("");
  useEffect(() => {
    if (!active) {
      setText("");
      return;
    }
    if (reduceMotion) {
      setText(DEMO_VALUE);
      return;
    }
    let timer = 0;
    let i = 0;
    let phase: "type" | "hold" | "erase" | "rest" = "type";
    const tick = () => {
      if (phase === "type") {
        i++;
        setText(DEMO_VALUE.slice(0, i));
        if (i >= DEMO_VALUE.length) phase = "hold";
        // a little unevenness so it reads as typing, slower after the @
        timer = window.setTimeout(tick, phase === "hold" ? 3600 : 55 + ((i * 37) % 7) * 9 + (DEMO_VALUE[i - 1] === "@" ? 220 : 0));
      } else if (phase === "hold") {
        phase = "erase";
        timer = window.setTimeout(tick, 0);
      } else if (phase === "erase") {
        i = Math.max(0, i - 2);
        setText(DEMO_VALUE.slice(0, i));
        if (i === 0) phase = "rest";
        timer = window.setTimeout(tick, phase === "rest" ? 700 : 18);
      } else {
        phase = "type";
        timer = window.setTimeout(tick, 0);
      }
    };
    timer = window.setTimeout(tick, 900);
    return () => window.clearTimeout(timer);
  }, [active, reduceMotion]);
  const kind = text ? detectKind(text) : null;
  return { text, kind, done: text === DEMO_VALUE };
}

export function HubDemo({ demo }: { demo: HubDemoState }) {
  const shown = demo.kind;
  const I = shown ? TYPE_META[shown].icon : MagicWand;
  return (
    <div className="w-full max-w-[460px]" aria-hidden>
      <div
        className={cn(
          "flex h-[50px] items-center gap-3 rounded-[15px] border bg-plate pl-4 pr-2 transition-[border-color,box-shadow] duration-300",
          demo.done ? "border-mint-3 shadow-[0_0_0_4px_rgba(197,253,218,.06)]" : "border-wire-hi"
        )}
      >
        <span className="ident min-w-0 flex-1 truncate text-lead text-ink">
          {demo.text}
          <span className="ml-[1px] inline-block h-[18px] w-[1.5px] translate-y-[3px] animate-[caret_1s_steps(1)_infinite] bg-mint-2" />
        </span>
        <motion.span
          layout
          className={cn(
            "flex h-8 items-center gap-1.5 rounded-[9px] border px-2.5 text-small transition-colors duration-200",
            demo.done ? "border-[rgba(197,253,218,.4)] bg-[rgba(197,253,218,.08)] text-mint" : "border-wire-hi bg-plate-hi text-ink-2"
          )}
        >
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={shown ?? "auto"}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ type: "spring", stiffness: 600, damping: 34 }}
              className="flex items-center gap-1.5"
            >
              <I size={14} weight={demo.done ? "bold" : "regular"} />
              {shown ? TYPE_META[shown].one : "Auto"}
            </motion.span>
          </AnimatePresence>
        </motion.span>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {KINDS.map((k) => {
          const on = shown === k;
          const KI = TYPE_META[k].icon;
          return (
            <span
              key={k}
              className={cn(
                "flex h-7 items-center gap-1.5 rounded-chip border px-2 text-small transition-[color,border-color,background] duration-200",
                on && demo.done ? "border-[rgba(197,253,218,.4)] bg-[rgba(197,253,218,.07)] text-mint" : on ? "border-wire-hi bg-plate-top text-ink" : "border-wire text-ink-3"
              )}
            >
              <KI size={13} />
              {TYPE_META[k].one}
            </span>
          );
        })}
      </div>
      <p className="mt-3 text-small text-ink-3">Watch it change its mind as the address takes shape.</p>
    </div>
  );
}

// ---------------------------------------------------------------- step 3: depth

const DEPTH_TEXT: Record<1 | 2 | 3, string> = {
  1: "Looks up only what you typed. Fast, and the best place to start.",
  2: "Also follows the confirmed emails, domains, IP addresses and wallets it finds.",
  3: "Goes one hop further again. Slower, and noisier.",
};

export function DepthPicker() {
  const depth = useApp((s) => s.prefs.depth);
  const setPrefs = useApp((s) => s.setPrefs);
  return (
    <div className="w-full max-w-[460px]">
      <div className="flex items-center gap-3">
        <span className="text-body text-ink-2">Depth</span>
        <Segmented
          layoutKey="intro-depth"
          value={String(depth) as "1" | "2" | "3"}
          onChange={(v) => setPrefs({ depth: Number(v) as 1 | 2 | 3 })}
          options={[
            { value: "1", label: "1" },
            { value: "2", label: "2" },
            { value: "3", label: "3" },
          ]}
        />
      </div>
      <AnimatePresence mode="wait" initial={false}>
        <motion.p
          key={depth}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4 }}
          transition={{ duration: 0.16 }}
          className="mt-2.5 text-body text-ink-2"
        >
          {DEPTH_TEXT[depth]}
        </motion.p>
      </AnimatePresence>
      <p className="mt-1 text-small text-ink-3">Change it any time from the toolbar.</p>
      <div className="mt-6 flex items-center gap-3 rounded-tile border border-wire px-3 py-2.5 text-body text-ink-2">
        <span className="flex h-6 w-6 flex-none items-center justify-center">
          <Joint state="lead" size={10} />
        </span>
        <span>The small square on a card marks a lead nobody has followed yet.</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- step 4: confidence

const CONF_ORDER: Confidence[] = ["confirmed", "likely", "unverified"];
const SEV_ORDER: Severity[] = ["critical", "high", "medium", "low"];

export function ConfidenceGuide() {
  return (
    <div className="w-full max-w-[470px]">
      <ul className="flex flex-col gap-2.5">
        {CONF_ORDER.map((c, i) => (
          <motion.li
            key={c}
            initial={{ opacity: 0, x: -8 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ type: "spring", stiffness: 380, damping: 30, delay: 0.25 + i * 0.07 }}
            className="grid grid-cols-[96px_1fr] items-baseline gap-3"
          >
            <span>
              <ConfidenceBadge value={c} />
            </span>
            <span className="text-body text-ink-2">{CONFIDENCE_META[c].explain}</span>
          </motion.li>
        ))}
      </ul>
      <div className="mt-6 text-body text-ink-2">Findings are things worth acting on, ranked by how much they matter.</div>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {SEV_ORDER.map((s, i) => (
          <motion.span key={s} initial={{ opacity: 0, scale: 0.8 }} animate={{ opacity: 1, scale: 1 }} transition={{ type: "spring", stiffness: 500, damping: 26, delay: 0.5 + i * 0.06 }}>
            <SeverityPill value={s} />
          </motion.span>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- step 5: local

const LOCAL: { icon: Icon; text: ReactNode }[] = [
  { icon: HardDrives, text: "Export a case as a file when you want to hand it to someone or keep a copy elsewhere." },
  { icon: EyeSlash, text: "No telemetry. Apart from the lookups you run and an update check you can switch off, nothing leaves this machine." },
  {
    icon: ShieldCheck,
    text: (
      <>
        Lookups go straight from this machine to each source. To keep your own address out of them, route them through a proxy or Tor in{" "}
        <span className="text-ink">Settings</span>.
      </>
    ),
  },
];

export function LocalFacts() {
  return (
    <ul className="flex w-full max-w-[470px] flex-col gap-3.5">
      {LOCAL.map(({ icon: I, text }, i) => (
        <motion.li
          key={i}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ type: "spring", stiffness: 380, damping: 30, delay: 0.25 + i * 0.08 }}
          className="flex items-start gap-3"
        >
          <span className="mt-[1px] flex h-7 w-7 flex-none items-center justify-center rounded-[8px] border border-wire-hi bg-plate-hi text-ink-2">
            <I size={15} />
          </span>
          <span className="text-body text-ink-2">{text}</span>
        </motion.li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- step 6: responsible use

export function ResponsibleUse({ agreed, onAgree }: { agreed: boolean; onAgree: (v: boolean) => void }) {
  return (
    <div className="w-full max-w-[480px]">
      <p className="text-body text-ink-2">
        Only investigate people and systems you have a legitimate reason to look into: your own accounts, your organisation's assets, or an engagement you are authorised
        for. Never use what you find to harass, stalk or expose anyone.
      </p>
      <label
        className={cn(
          "mt-5 flex cursor-pointer items-center gap-3 rounded-tile border px-3.5 py-3 transition-colors duration-200",
          agreed ? "border-[rgba(197,253,218,.35)] bg-[rgba(197,253,218,.05)]" : "border-wire-hi bg-plate hover:border-[#4a4a4a]"
        )}
      >
        <input type="checkbox" className="peer sr-only" checked={agreed} onChange={(e) => onAgree(e.target.checked)} />
        <span
          className={cn(
            "relative flex h-[18px] w-[18px] flex-none items-center justify-center rounded-[5px] border transition-[background,border-color,box-shadow] duration-200 peer-focus-visible:outline peer-focus-visible:outline-[1.5px] peer-focus-visible:outline-offset-2 peer-focus-visible:outline-mint-2",
            agreed ? "border-mint bg-mint shadow-[0_0_12px_-2px_var(--mint-3)]" : "border-[#4a4a4a] bg-ground"
          )}
          aria-hidden
        >
          <motion.svg width="11" height="11" viewBox="0 0 12 12" initial={false} animate={{ opacity: agreed ? 1 : 0, scale: agreed ? 1 : 0.5 }} transition={{ type: "spring", stiffness: 600, damping: 26 }}>
            <path d="M2.2 6.3 4.8 8.8 9.8 3.4" fill="none" stroke="var(--mint-ink)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
          </motion.svg>
        </span>
        <span className={cn("text-body transition-colors", agreed ? "text-ink" : "text-ink-2")}>I'll use Vantage for legitimate research only</span>
      </label>
    </div>
  );
}
