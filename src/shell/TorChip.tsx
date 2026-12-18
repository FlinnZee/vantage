import { AnimatePresence, motion } from "motion/react";
import { openSettings } from "../settings/nav";
import { useApp } from "../store/app";
import { cn } from "../lib/cn";
import { Tip } from "../ui/controls";
import { torChip, useTor, useTorPolling } from "./torStatus";

/** Shows in the title bar while Route through Tor is on, connecting or failed; opens Settings > Engine. */
export function TorChip() {
  const online = useApp((s) => s.backend.status === "online");
  useTorPolling(online);
  const tor = useTor((s) => s.status);
  const busy = useTor((s) => s.busy);
  const view = online || busy ? torChip(tor, busy) : null;

  return (
    <AnimatePresence initial={false}>
      {view && (
        <motion.div
          key="tor"
          className="flex-none"
          initial={{ opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.96 }}
          transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        >
          <Tip label={view.tip} side="left">
            <button
              type="button"
              onClick={() => openSettings("engine")}
              aria-label={`${view.text}: ${view.tip.replace(/\.$/, "")}. Open Engine settings`}
              className={cn(
                "flex h-7 items-center gap-2 rounded-chip border bg-slab px-2.5 text-small transition-colors hover:border-wire-hi",
                view.joint === "error"
                  ? "border-[rgba(255,107,98,.4)] text-ink"
                  : view.joint === "done"
                    ? "border-[rgba(197,253,218,.22)] text-ink-2 hover:text-ink"
                    : "border-wire text-ink-2 hover:text-ink",
              )}
            >
              <span className="joint" data-state={view.joint} />
              <span className="tabular-nums">{view.text}</span>
            </button>
          </Tip>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
