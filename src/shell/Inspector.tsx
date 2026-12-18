import { AnimatePresence, motion } from "motion/react";
import { CaretDoubleRight } from "@phosphor-icons/react";
import { useApp, useSelected } from "../store/app";
import { IconButton, Tabs } from "../ui/controls";
import { DetailsTab } from "./inspector/DetailsTab";
import { FindingsTab } from "./inspector/FindingsTab";
import { ActivityTab } from "./inspector/ActivityTab";

export function Inspector() {
  const inspector = useApp((s) => s.inspector);
  const setInspector = useApp((s) => s.setInspector);
  const doc = useApp((s) => s.doc);
  const selected = useSelected();
  const findingCount = Object.values(doc.entities).reduce((n, e) => n + (e.findings?.length ?? 0), 0);

  return (
    <AnimatePresence initial={false}>
      {inspector.open && (
        <motion.aside
          key="inspector"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width: 344, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={{ type: "spring", stiffness: 420, damping: 40 }}
          className="flex flex-none flex-col overflow-hidden"
          data-tour="inspector"
        >
          <div className="mb-3 mr-3 flex w-[332px] flex-1 flex-col overflow-hidden rounded-panel slab">
            <div className="flex items-center border-b border-wire pr-2">
              <div className="flex-1">
                <Tabs
                  bare
                  layoutKey="inspector"
                  value={inspector.tab}
                  onChange={(tab) => setInspector({ tab })}
                  tabs={[
                    { value: "details", label: "Details" },
                    { value: "findings", label: "Findings", count: findingCount, alarm: findingCount > 0 },
                    { value: "activity", label: "Activity" },
                  ]}
                />
              </div>
              <IconButton icon={CaretDoubleRight} label="Hide panel" hint="Ctrl I" size={26} tipSide="left" onClick={() => setInspector({ open: false })} />
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <AnimatePresence mode="wait" initial={false}>
                <motion.div
                  key={inspector.tab + (inspector.tab === "details" ? selected?.id ?? "none" : "")}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -4 }}
                  transition={{ duration: 0.16 }}
                >
                  {inspector.tab === "details" && <DetailsTab />}
                  {inspector.tab === "findings" && <FindingsTab />}
                  {inspector.tab === "activity" && <ActivityTab />}
                </motion.div>
              </AnimatePresence>
            </div>
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
