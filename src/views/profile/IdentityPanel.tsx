import { memo } from "react";
import { motion } from "motion/react";
import { Quiet } from "./AccountsPanel";
import { EntityRow } from "./EntityRow";
import { SectionTitle } from "./bits";
import type { Dossier } from "./dossier";

export const IdentityPanel = memo(function IdentityPanel({ d, selectedId, onSelect }: { d: Dossier; selectedId: string | null; onSelect: (id: string) => void }) {
  if (!d.identity.length) {
    return <Quiet>No names, emails, handles or numbers have turned up yet. They appear here as sources find them, strongest first.</Quiet>;
  }
  let n = 0;
  return (
    <div className="flex max-w-[920px] flex-col gap-9">
      {d.identity.map((g) => (
        <section key={g.key}>
          <SectionTitle count={g.items.length}>{g.title}</SectionTitle>
          <div className="-mx-2 flex flex-col">
            {g.items.map((e) => (
              <motion.div
                key={e.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ type: "spring", stiffness: 420, damping: 32, delay: Math.min(n++, 16) * 0.025 }}
              >
                <EntityRow entity={e} selected={e.id === selectedId} onSelect={onSelect} />
              </motion.div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
});
