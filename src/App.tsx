import { lazy, Suspense, useEffect, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { isTauri } from "./engine/api";
import { flushBeforeClose, useApp } from "./store/app";
import { Titlebar } from "./shell/Titlebar";
import { CaseRail } from "./shell/CaseRail";
import { Toolbar } from "./shell/Toolbar";
import { Inspector } from "./shell/Inspector";
import { Splash } from "./shell/Splash";
import { useShortcuts } from "./shell/useShortcuts";
import { Toasts } from "./ui/overlays";
import { AskHost } from "./ui/ask";
import { ViewBoundary } from "./ui/ViewBoundary";
import { CommandPalette } from "./palette/CommandPalette";
import { SettingsSheet } from "./settings/SettingsSheet";
import { Intro } from "./onboarding/Intro";
import { Tour } from "./onboarding/Tour";

const Board = lazy(() => import("./views/board/Board"));
const Profile = lazy(() => import("./views/profile/Profile"));
const Globe = lazy(() => import("./views/globe/Globe"));
const Timeline = lazy(() => import("./views/timeline/Timeline"));
const TableView = lazy(() => import("./views/table/TableView"));

const SPLASH_MIN_MS = 1500;

const VIEW_NAMES = { board: "Board", profile: "Profile", globe: "Globe", timeline: "Timeline", table: "Table" } as const;

export default function App() {
  const ready = useApp((s) => s.ready);
  const view = useApp((s) => s.view);
  const caseId = useApp((s) => s.doc.id);
  const reduceMotion = useApp((s) => s.prefs.reduceMotion);
  const onboarding = useApp((s) => s.onboarding);
  const [splashDone, setSplashDone] = useState(false);

  useShortcuts();

  useEffect(() => {
    void useApp.getState().boot();
    const t = window.setTimeout(() => setSplashDone(true), SPLASH_MIN_MS);
    return () => window.clearTimeout(t);
  }, []);

  // Write the open case when the window goes, so the last changes (a run still streaming
  // included) are not left waiting for a save that never comes.
  useEffect(() => {
    const onHide = () => void useApp.getState().flushSave().catch(() => undefined);
    window.addEventListener("pagehide", onHide);
    let unlisten: (() => void) | undefined;
    let gone = false;
    if (isTauri()) {
      void import("@tauri-apps/api/window")
        // not prevented: Tauri destroys the window once the handler resolves
        .then(({ getCurrentWindow }) => getCurrentWindow().onCloseRequested(() => flushBeforeClose()))
        .then((off) => {
          if (gone) off();
          else unlisten = off;
        })
        .catch(() => undefined);
    }
    return () => {
      gone = true;
      unlisten?.();
      window.removeEventListener("pagehide", onHide);
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("reduce-motion", reduceMotion);
  }, [reduceMotion]);

  const showSplash = !ready || !splashDone;

  return (
    <MotionConfig reducedMotion={reduceMotion ? "always" : "user"}>
      <div className="flex h-full w-full flex-col">
        <Titlebar />
        <div className="flex min-h-0 flex-1">
          <CaseRail />
          <main className="flex min-w-0 flex-1 flex-col pb-3 pl-1 pr-3">
            <Toolbar />
            <section className="relative min-h-0 flex-1 overflow-hidden rounded-panel border border-wire bg-slab" data-tour="stage">
              <Suspense fallback={<StageFallback />}>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={view}
                    className="absolute inset-0"
                    initial={{ opacity: 0, scale: 0.992 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 1.006 }}
                    transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
                  >
                    <ViewBoundary
                      resetKey={caseId}
                      name={VIEW_NAMES[view]}
                      onLeave={view === "board" ? undefined : () => useApp.getState().setView("board")}
                    >
                      {view === "board" && <Board />}
                      {view === "profile" && <Profile />}
                      {view === "globe" && <Globe />}
                      {view === "timeline" && <Timeline />}
                      {view === "table" && <TableView />}
                    </ViewBoundary>
                  </motion.div>
                </AnimatePresence>
              </Suspense>
            </section>
          </main>
          <Inspector />
        </div>
      </div>

      <CommandPalette />
      <SettingsSheet />
      <Toasts />
      <AskHost />
      {!showSplash && onboarding.tour && <Tour />}
      <AnimatePresence>{!showSplash && onboarding.open && <Intro key="intro" />}</AnimatePresence>
      <AnimatePresence>{showSplash && <Splash key="splash" />}</AnimatePresence>
    </MotionConfig>
  );
}

function StageFallback() {
  return <div className="dot-field absolute inset-0 opacity-60" />;
}
