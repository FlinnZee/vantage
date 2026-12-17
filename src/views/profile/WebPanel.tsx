import { memo, useMemo } from "react";
import { motion } from "motion/react";
import { ArrowSquareOut } from "@phosphor-icons/react";
import type { Entity, EntityType } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { TYPE_META } from "../../lib/entity";
import { LINK_NOT_OPENED, openExternal, pivotLinks, type PivotLink } from "../../lib/pivot";
import { TypeTile } from "../../ui/entity-bits";
import { isIdentifier } from "./EntityRow";
import { SectionTitle } from "./bits";
import type { Dossier } from "./dossier";

const EXTRA: EntityType[] = ["domain", "ip", "url"];
const MAX_BLOCKS = 30;

async function go(link: PivotLink) {
  const ok = await openExternal(link.url);
  // pivot links are always web addresses, so a refusal means the browser did not open
  if (!ok) useApp.getState().toast(LINK_NOT_OPENED, "bad");
}

export const WebPanel = memo(function WebPanel({ d }: { d: Dossier }) {
  const select = useApp((s) => s.select);
  const seed = d.seed!;
  const others = useMemo(() => {
    const seen = new Set([seed.id]);
    const out: Entity[] = [];
    for (const e of [...d.identity.flatMap((g) => g.items), ...d.all.filter((e) => EXTRA.includes(e.type))]) {
      // nothing to search for on a result with no text
      if (seen.has(e.id) || !(e.value.trim() || e.label.trim())) continue;
      seen.add(e.id);
      out.push(e);
    }
    return out.slice(0, MAX_BLOCKS);
  }, [d.identity, d.all, seed.id]);
  const seedLinks = pivotLinks(seed);

  return (
    <div className="flex max-w-[980px] flex-col">
      <p className="mb-7 max-w-[66ch] text-body text-ink-2">
        These open in your own browser. Vantage does not visit them, so each site sees your normal connection rather than the proxy set in Settings.
      </p>

      <section className="rounded-panel border border-wire-hi bg-plate p-5">
        <div className="flex items-center gap-3">
          <TypeTile type={seed.type} size={36} state="seed" />
          <div className="min-w-0">
            <div className={cn("truncate text-lead text-ink", isIdentifier(seed) && "ident")}>{seed.value}</div>
            <div className="text-small text-ink-3">What you searched, {seedLinks.length} places to look</div>
          </div>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          {seedLinks.map((l, i) => (
            <LinkChip key={`${l.label}|${l.url}`} link={l} big index={i} />
          ))}
        </div>
      </section>

      {others.length > 0 && (
        <section className="mt-9">
          <SectionTitle count={others.length}>Everything else worth a search</SectionTitle>
          <div className="flex flex-col">
            {others.map((e) => (
              <div key={e.id} className="grid grid-cols-[minmax(0,230px)_minmax(0,1fr)] items-start gap-5 border-b border-wire py-3.5 last:border-b-0">
                <button onClick={() => select(e.id)} className="flex min-w-0 items-center gap-2.5 text-left">
                  <TypeTile type={e.type} size={26} />
                  <span className="min-w-0">
                    <span className={cn("block truncate text-body text-ink", isIdentifier(e) && "ident text-small")}>{e.label}</span>
                    <span className="block text-micro text-ink-3">{TYPE_META[e.type].one}</span>
                  </span>
                </button>
                <div className="flex flex-wrap gap-1.5">
                  {pivotLinks(e).map((l) => (
                    <LinkChip key={`${l.label}|${l.url}`} link={l} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
});

const LinkChip = memo(function LinkChip({ link, big, index = 0 }: { link: PivotLink; big?: boolean; index?: number }) {
  return (
    <motion.button
      initial={big ? { opacity: 0, y: 8, scale: 0.92 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 520, damping: 28, delay: index * 0.03 }}
      whileHover={{ y: -1 }}
      whileTap={{ scale: 0.96 }}
      title={link.url}
      onClick={() => void go(link)}
      className={cn(
        "group inline-flex items-center gap-1.5 whitespace-nowrap rounded-chip border text-ink-2 transition-colors hover:text-ink",
        big
          ? "h-8 border-wire-hi bg-plate-hi px-3 text-body hover:border-ink-4 hover:bg-plate-top"
          : "h-7 border-wire bg-plate px-2.5 text-small hover:border-wire-hi hover:bg-plate-hi"
      )}
    >
      {link.label}
      <ArrowSquareOut size={big ? 13 : 12} className="text-ink-3 transition-colors group-hover:text-ink-2" />
    </motion.button>
  );
});
