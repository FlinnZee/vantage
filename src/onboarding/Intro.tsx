// First-launch intro: six short steps beside one live 3D scene that morphs from
// step to step, ending with the responsible-use acknowledgement.

import { lazy, Suspense, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { ArrowLeft } from "@phosphor-icons/react";
import { useApp } from "../store/app";
import { cn } from "../lib/cn";
import { LogoMark, Wordmark } from "../brand/Logo";
import { Button, Kbd } from "../ui/controls";
import { ConfidenceGuide, DepthPicker, HubDemo, LocalFacts, ResponsibleUse, STEPS, useHubDemo } from "./steps";
import "./onboarding.css";

// three.js is only fetched when the intro actually opens, not on every launch
const IntroCanvas = lazy(() => import("./IntroScene").then((m) => ({ default: m.IntroCanvas })));

const LAST = STEPS.length - 1;
const EASE = [0.16, 1, 0.3, 1] as const;
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusablesIn(root: HTMLElement): HTMLElement[] {
  // the checkbox is visually hidden (sr-only), so it has no offsetParent but still takes focus
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((n) => n.offsetParent !== null || n.tagName === "INPUT");
}

function useReducedMotion(): boolean {
  const pref = useApp((s) => s.prefs.reduceMotion);
  const [system, setSystem] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const on = () => setSystem(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return pref || system;
}

export function Intro() {
  const finishOnboarding = useApp((s) => s.finishOnboarding);
  const openDemo = useApp((s) => s.openDemo);
  const depth = useApp((s) => s.prefs.depth);
  const reduceMotion = useReducedMotion();

  const [step, setStep] = useState(0);
  const [dir, setDir] = useState(1);
  const [seen, setSeen] = useState(0);
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const first = useRef(true);
  const shell = useRef<HTMLDivElement>(null);
  const nextBtn = useRef<HTMLButtonElement>(null);

  const demo = useHubDemo(step === 1, reduceMotion);

  const stepRef = useRef(0);
  const go = useCallback((to: number) => {
    const cur = stepRef.current;
    const next = Math.max(0, Math.min(LAST, to));
    if (next === cur) return;
    stepRef.current = next;
    first.current = false;
    setDir(next > cur ? 1 : -1);
    setStep(next);
    setSeen((s) => Math.max(s, next));
  }, []);

  const focusHome = useCallback(() => {
    const root = shell.current;
    if (!root) return;
    const target = nextBtn.current ?? root.querySelector<HTMLElement>('input[type="checkbox"]') ?? focusablesIn(root)[0];
    target?.focus({ preventScroll: true });
  }, []);

  // focus lands inside the intro so the keyboard works straight away
  useEffect(() => {
    const t = window.setTimeout(focusHome, 650);
    return () => window.clearTimeout(t);
  }, [focusHome]);

  // The workspace keeps loading underneath (the board focuses its search field
  // when it mounts), so shut it off while the intro is up: inert takes it out of
  // the tab order, pointer and screen reader, and anything that still grabs focus
  // is sent back here. It opens up again as soon as the exit animation starts.
  const present = useIsPresent();
  useEffect(() => {
    const root = shell.current;
    const parent = root?.parentElement;
    if (!root || !parent || !present) return;
    const shut: HTMLElement[] = [];
    for (const node of Array.from(parent.children)) {
      if (node === root || !(node instanceof HTMLElement) || node.inert) continue;
      node.inert = true;
      shut.push(node);
    }
    const guard = (e: FocusEvent) => {
      if (e.target instanceof Node && !root.contains(e.target)) focusHome();
    };
    document.addEventListener("focusin", guard);
    return () => {
      document.removeEventListener("focusin", guard);
      for (const node of shut) node.inert = false;
    };
  }, [present, focusHome]);

  // a step change can unmount the focused button (Next is gone on the last step): put focus back
  useEffect(() => {
    if (first.current) return;
    const t = window.setTimeout(() => {
      const root = shell.current;
      if (root && !root.contains(document.activeElement)) focusHome();
    }, 260);
    return () => window.clearTimeout(t);
  }, [step, focusHome]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.isContentEditable) && e.key !== "Escape") return;
      if (e.key === "ArrowRight" || e.key === "PageDown") {
        e.preventDefault();
        e.stopImmediatePropagation();
        go(step + 1);
      } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
        e.preventDefault();
        e.stopImmediatePropagation();
        go(step - 1);
      } else if (e.key === "Escape") {
        // skipping still passes through the responsible-use step
        e.preventDefault();
        e.stopImmediatePropagation();
        go(LAST);
      } else if (/^[1-9]$/.test(e.key) || ((e.ctrlKey || e.metaKey) && ["k", "n", "b", "i", ","].includes(e.key.toLowerCase()))) {
        // the app's own shortcuts wait until the intro is done
        e.stopImmediatePropagation();
        if (e.ctrlKey || e.metaKey) e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [go, step]);

  // keep Tab inside the intro
  const onTrap = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Tab" || !shell.current) return;
    const items = focusablesIn(shell.current);
    if (!items.length) return;
    const firstEl = items[0];
    const lastEl = items[items.length - 1];
    if (e.shiftKey && document.activeElement === firstEl) {
      e.preventDefault();
      lastEl.focus();
    } else if (!e.shiftKey && document.activeElement === lastEl) {
      e.preventDefault();
      firstEl.focus();
    }
  };

  const finish = async (how: "demo" | "new" | "skip") => {
    if (busy) return;
    setBusy(true);
    if (how === "demo") {
      try {
        await openDemo();
      } catch {
        // storage refused the sample case; let them in anyway rather than trap them here
        useApp.getState().toast("The demo case could not be opened. You can start a new case instead.", "bad");
      }
    }
    if (how === "new") {
      const s = useApp.getState();
      if (Object.keys(s.doc.entities).length || Object.keys(s.doc.notes).length) s.newCase();
      s.setView("board");
    }
    finishOnboarding(how !== "skip");
  };

  const copy = STEPS[step];
  const slide = reduceMotion ? 0 : 18 * dir;

  return (
    <motion.div
      ref={shell}
      role="dialog"
      aria-modal="true"
      data-onboarding
      aria-labelledby="intro-title"
      className="fixed inset-0 z-[90] overflow-hidden bg-ground"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: { duration: 0.5, ease: EASE } }}
      exit={{ opacity: 0, scale: 1.035, filter: "blur(4px)", transition: { duration: 0.55, ease: EASE } }}
      onKeyDown={onTrap}
    >
      <div className="dot-field absolute inset-0 opacity-50 [mask-image:radial-gradient(900px_620px_at_68%_50%,#000_10%,transparent_75%)]" />
      <div className="intro-light absolute inset-0" />

      <motion.div
        className="absolute inset-0"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: 0.25, duration: reduceMotion ? 0.2 : 1.4, ease: EASE }}
      >
        <Suspense fallback={null}>
          <IntroCanvas step={step} typed={demo.kind} typedDone={demo.done} depth={depth} agreed={agreed} reduceMotion={reduceMotion} />
        </Suspense>
      </motion.div>
      <div className="intro-scrim pointer-events-none absolute inset-0" />

      {/* brand */}
      <motion.header
        className="absolute left-0 right-0 top-0 flex items-center justify-between px-10 pt-8"
        initial={{ opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.15, duration: 0.5, ease: EASE }}
      >
        <div className="flex items-center gap-2.5">
          <LogoMark size={22} className="text-ink" />
          <Wordmark className="text-[17px] text-ink" />
          <span className="ml-1 text-small text-ink-3">by dr.v0id</span>
        </div>
        <div className="flex h-7 items-center">
          {step < LAST && (
            <Button tone="quiet" size="sm" onClick={() => go(LAST)} trailing={<Kbd className="ml-1">Esc</Kbd>}>
              Skip intro
            </Button>
          )}
        </div>
      </motion.header>

      {/* copy */}
      <div className="absolute bottom-[112px] left-0 top-[88px] flex w-[min(660px,50vw)] items-center pl-[clamp(40px,6.5vw,104px)] pr-6">
        <AnimatePresence mode="wait" initial={false} custom={dir}>
          <motion.section
            key={copy.id}
            className="w-full"
            initial={{ opacity: 0, x: slide }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: -slide, transition: { duration: 0.18, ease: EASE } }}
            transition={{ type: "spring", stiffness: 320, damping: 34 }}
          >
            <h1 id="intro-title" className="display text-[clamp(38px,3.9vw,54px)] leading-[0.98] text-ink">
              {copy.title.map((line, i) => (
                <span key={line} className="block overflow-hidden whitespace-nowrap pb-[0.08em]">
                  <motion.span
                    className="block"
                    initial={{ y: reduceMotion ? 0 : "108%" }}
                    animate={{ y: "0%" }}
                    transition={{ type: "spring", stiffness: 220, damping: 28, delay: (first.current ? 0.45 : 0.06) + i * 0.08 }}
                  >
                    {line}
                  </motion.span>
                </span>
              ))}
            </h1>
            <motion.p
              className="mt-5 max-w-[60ch] text-lead text-ink-2"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: first.current ? 0.7 : 0.16, duration: 0.45, ease: EASE }}
            >
              {copy.body}
            </motion.p>
            <motion.div
              className="mt-7"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: first.current ? 0.85 : 0.24, type: "spring", stiffness: 300, damping: 30 }}
            >
              {step === 1 && <HubDemo demo={demo} />}
              {step === 2 && <DepthPicker />}
              {step === 3 && <ConfidenceGuide />}
              {step === 4 && <LocalFacts />}
              {step === 5 && (
                <>
                  <ResponsibleUse agreed={agreed} onAgree={setAgreed} />
                  <div className="mt-6 flex flex-wrap items-center gap-2">
                    <Button tone="primary" size="lg" disabled={!agreed || busy} onClick={() => void finish("demo")}>
                      Open the demo case
                    </Button>
                    <Button tone="plain" size="lg" disabled={!agreed || busy} onClick={() => void finish("new")}>
                      Start a new case
                    </Button>
                    <Button tone="quiet" disabled={!agreed || busy} onClick={() => void finish("skip")} className="ml-1">
                      Skip the tour
                    </Button>
                  </div>
                  <p className={cn("mt-2.5 text-small transition-colors duration-200", agreed ? "text-ink-3" : "text-ink-4")}>
                    {agreed ? "The first two start a short tour of the workspace." : "Tick the box to continue."}
                  </p>
                </>
              )}
            </motion.div>
          </motion.section>
        </AnimatePresence>
      </div>

      {/* step indicator and navigation */}
      <motion.footer
        className="absolute bottom-0 left-0 flex w-[min(660px,50vw)] items-center gap-6 pb-11 pl-[clamp(40px,6.5vw,104px)] pr-6"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.95, duration: 0.5, ease: EASE }}
      >
        <StepJoints step={step} seen={seen} onPick={go} />
        <div className="flex-1" />
        {step < LAST ? (
          <div className="flex h-10 items-center gap-2">
            <Button
              tone="quiet"
              icon={ArrowLeft}
              onClick={() => go(step - 1)}
              disabled={step === 0}
              className={cn("transition-opacity", step === 0 && "invisible")}
            >
              Back
            </Button>
            <Button ref={nextBtn} tone="primary" size="lg" onClick={() => go(step + 1)} className="min-w-[112px]">
              {step === 0 ? "Show me" : "Next"}
            </Button>
          </div>
        ) : (
          <div className="flex h-10 items-center">
            <Button tone="quiet" icon={ArrowLeft} onClick={() => go(step - 1)}>
              Back
            </Button>
          </div>
        )}
      </motion.footer>

      <span className="pointer-events-none absolute bottom-11 right-10 hidden items-center gap-1.5 text-small text-ink-4 min-[1180px]:flex">
        <Kbd>←</Kbd>
        <Kbd>→</Kbd>
        <span className="ml-1">to move between steps</span>
      </span>
    </motion.div>
  );
}

function StepJoints({ step, seen, onPick }: { step: number; seen: number; onPick: (i: number) => void }) {
  return (
    <div className="flex items-center gap-2" role="group" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
      {STEPS.map((s, i) => {
        const on = i <= step;
        const reachable = i <= seen;
        return (
          <button
            key={s.id}
            type="button"
            disabled={!reachable}
            onClick={() => onPick(i)}
            aria-label={`Go to step ${i + 1}`}
            aria-current={i === step ? "step" : undefined}
            className="group flex h-5 items-center justify-center px-[1px] disabled:cursor-default"
          >
            <motion.span
              className="block rounded-[2.5px] border"
              animate={{
                width: i === step ? 18 : 8,
                height: 8,
                backgroundColor: on ? "#c5fdda" : "#0e0e0e",
                borderColor: on ? "#c5fdda" : reachable ? "#6e6e6e" : "#3a3a3a",
                boxShadow: i === step ? "0 0 12px -1px rgba(78,139,95,.95)" : "0 0 0 0 rgba(0,0,0,0)",
              }}
              transition={{ type: "spring", stiffness: 520, damping: 34 }}
            />
          </button>
        );
      })}
      <span className="ml-2 text-small tabular-nums text-ink-3">
        {step + 1} of {STEPS.length}
      </span>
    </div>
  );
}
