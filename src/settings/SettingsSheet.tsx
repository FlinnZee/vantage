import { useEffect, useRef, type ComponentType } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowsClockwise, Cpu, Database, Graph, Info, Key, Plugs, Sparkle, X, type Icon } from "@phosphor-icons/react";
import { useApp } from "../store/app";
import { cn } from "../lib/cn";
import { IconButton, Kbd } from "../ui/controls";
import { Portal } from "../ui/overlays";
import { APP_VERSION } from "../version";
import { useSettingsNav, type SettingsSection } from "./nav";
import { useLaunchUpdateCheck, useUpdates } from "./updates";
import { EngineSection } from "./sections/Engine";
import { SourcesSection } from "./sections/Sources";
import { KeysSection } from "./sections/Keys";
import { AppearanceSection, InvestigationSection } from "./sections/General";
import { UpdatesSection } from "./sections/Updates";
import { DataSection } from "./sections/Data";
import { AboutSection } from "./sections/About";

const SECTIONS: { id: SettingsSection; label: string; icon: Icon; view: ComponentType }[] = [
  { id: "engine", label: "Engine", icon: Cpu, view: EngineSection },
  { id: "sources", label: "Sources", icon: Plugs, view: SourcesSection },
  { id: "keys", label: "API keys", icon: Key, view: KeysSection },
  { id: "investigation", label: "Investigation", icon: Graph, view: InvestigationSection },
  { id: "appearance", label: "Appearance and motion", icon: Sparkle, view: AppearanceSection },
  { id: "updates", label: "Updates", icon: ArrowsClockwise, view: UpdatesSection },
  { id: "data", label: "Data", icon: Database, view: DataSection },
  { id: "about", label: "About", icon: Info, view: AboutSection },
];

export function SettingsSheet() {
  const open = useApp((s) => s.settingsOpen);
  // lives here because this component is always mounted, so the check needs no wiring in App
  useLaunchUpdateCheck();
  return (
    <Portal>
      <AnimatePresence>{open && <Sheet key="settings" />}</AnimatePresence>
    </Portal>
  );
}

// roving-tabindex items (the inactive section tabs) are skipped, as the browser would skip them
const FOCUSABLE = [
  'button:not([disabled]):not([tabindex="-1"])',
  'input:not([disabled]):not([tabindex="-1"])',
  '[href]:not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function Sheet() {
  const section = useSettingsNav((s) => s.section);
  // active and paid sources are off until chosen, so only the ones the person turned off count here
  const sourcesOff = useApp((s) => s.backend.sources.filter((x) => !x.enabled && !x.active && !x.paid).length);
  const engineStatus = useApp((s) => s.backend.status);
  const updateReady = useUpdates((s) => !!s.info?.hasUpdate);
  const panel = useRef<HTMLDivElement>(null);
  const navRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const close = () => useApp.getState().setSettings(false);
  const Active = SECTIONS.find((s) => s.id === section)?.view ?? EngineSection;

  // Keys are handled on the sheet itself so they stop there: an Escape that closes
  // the sheet should not also clear the board selection behind it. Inner controls
  // that use Escape themselves (the delete confirmation) stop it before it gets here.
  const onSheetKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "Tab" || !panel.current) return;
    const items = Array.from(panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    requestAnimationFrame(() => navRefs.current[useSettingsNav.getState().section]?.focus({ preventScroll: true }));
    // focus can still end up outside the sheet (a click on the backdrop edge, a toast);
    // pull it back in rather than let keys reach the app underneath
    const onKey = (e: KeyboardEvent) => {
      if (!panel.current || panel.current.contains(document.activeElement)) return;
      if (document.querySelectorAll('[aria-modal="true"]').length > 1 || document.querySelector('[role="menu"]')) return;
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      } else if (e.key === "Tab") {
        e.preventDefault();
        panel.current.querySelector<HTMLElement>(FOCUSABLE)?.focus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);

  const pick = (id: SettingsSection) => useSettingsNav.setState({ section: id });

  const onNavKey = (e: React.KeyboardEvent, i: number) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const next = SECTIONS[(i + (e.key === "ArrowDown" ? 1 : SECTIONS.length - 1)) % SECTIONS.length];
    pick(next.id);
    navRefs.current[next.id]?.focus();
  };

  const badge = (id: SettingsSection) => {
    if (id === "engine" && engineStatus !== "online") return <span className="joint" data-state={engineStatus === "booting" ? "running" : "error"} />;
    if (id === "sources" && sourcesOff > 0) return <span className="text-micro tabular-nums text-ink-3">{sourcesOff} off</span>;
    if (id === "updates" && updateReady) return <span className="joint" data-state="done" title="A new version is available" />;
    return null;
  };

  return (
    <>
      <motion.div
        className="fixed inset-0 z-[65] bg-black/50"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0, transition: { duration: 0.18 } }}
        onMouseDown={close}
      />
      <motion.div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Settings"
        tabIndex={-1}
        onKeyDown={onSheetKey}
        // nothing is meant to scroll the sheet itself; focusing a field near an edge would
        // otherwise slide the whole sheet sideways and cut off the section list
        onScroll={(e) => {
          const el = e.currentTarget;
          if (e.target === el && (el.scrollLeft || el.scrollTop)) el.scrollTo(0, 0);
        }}
        initial={{ x: 56, opacity: 0, scale: 0.985 }}
        animate={{ x: 0, opacity: 1, scale: 1 }}
        exit={{ x: 40, opacity: 0, transition: { duration: 0.18, ease: [0.4, 0, 1, 1] } }}
        transition={{ type: "spring", stiffness: 380, damping: 36, mass: 0.9 }}
        style={{ transformOrigin: "100% 50%" }}
        className="fixed bottom-2.5 right-2.5 top-2.5 z-[66] flex w-[min(900px,calc(100vw-80px))] overflow-hidden rounded-panel outline-none floating"
      >
        <nav className="flex w-[244px] flex-none flex-col border-r border-wire bg-[rgba(14,14,14,.55)] px-3 pb-4 pt-5" aria-label="Settings sections">
          <div className="display-soft mb-5 px-2.5 text-h3 text-ink">Settings</div>
          <ul className="flex flex-col gap-0.5" role="tablist" aria-orientation="vertical">
            {SECTIONS.map((s, i) => {
              const active = s.id === section;
              const I = s.icon;
              return (
                <li key={s.id}>
                  <button
                    ref={(el) => {
                      navRefs.current[s.id] = el;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    tabIndex={active ? 0 : -1}
                    onClick={() => pick(s.id)}
                    onKeyDown={(e) => onNavKey(e, i)}
                    className={cn(
                      "relative flex h-9 w-full items-center gap-2.5 rounded-tile px-2.5 text-left text-body transition-colors",
                      active ? "text-ink" : "text-ink-2 hover:bg-plate-hi hover:text-ink",
                    )}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-nav"
                        className="absolute inset-0 rounded-tile border border-wire-hi bg-plate-top"
                        transition={{ type: "spring", stiffness: 560, damping: 42 }}
                      >
                        <span className="absolute -left-[3.5px] top-1/2 h-[6px] w-[6px] -translate-y-1/2 rounded-[2px] bg-mint shadow-[0_0_10px_var(--mint-3)]" />
                      </motion.span>
                    )}
                    <I size={16} weight={active ? "bold" : "regular"} className={cn("relative", active ? "text-mint" : "text-ink-3")} />
                    <span className="relative min-w-0 flex-1 truncate">{s.label}</span>
                    <span className="relative">{badge(s.id)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex-1" />
          <div className="flex items-center justify-between px-2.5 text-micro text-ink-4">
            <span>Vantage {APP_VERSION}</span>
            <span className="flex items-center gap-1.5">
              <Kbd>Esc</Kbd> to close
            </span>
          </div>
        </nav>

        <div className="relative min-w-0 flex-1">
          <div className="absolute right-3 top-3 z-10">
            <IconButton icon={X} label="Close settings" hint="Esc" size={30} tipSide="left" onClick={close} />
          </div>
          <div className="h-full overflow-y-auto overscroll-contain" role="tabpanel" aria-label={SECTIONS.find((s) => s.id === section)?.label}>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={section}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6, transition: { duration: 0.1 } }}
                transition={{ type: "spring", stiffness: 460, damping: 38 }}
                className="mx-auto max-w-[620px] px-10 pb-14 pt-9"
              >
                <Active />
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
      </motion.div>
    </>
  );
}
