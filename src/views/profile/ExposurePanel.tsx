import { memo, useMemo } from "react";
import { motion } from "motion/react";
import type { CaseDoc, Entity, Severity } from "../../engine/types";
import { SEVERITY_RANK } from "../../engine/types";
import { cn } from "../../lib/cn";
import { SEVERITY_LABEL, topSeverity } from "../../lib/entity";
import { ConfidenceBadge, SeverityPill, TypeTile, tileState } from "../../ui/entity-bits";
import { Quiet } from "./AccountsPanel";
import { FindingLine } from "./FindingLine";
import { SectionTitle } from "./bits";
import { neighbours, yearOf, type Dossier } from "./dossier";

const ORDER: Severity[] = ["critical", "high", "medium", "low", "info"];

export const ExposurePanel = memo(function ExposurePanel({
  d,
  doc,
  selectedId,
  onSelect,
}: {
  d: Dossier;
  doc: CaseDoc;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const counts = useMemo(() => {
    const c: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const r of d.findings) c[r.finding.severity]++;
    return c;
  }, [d.findings]);

  if (!d.findings.length && !d.breaches.length && !d.services.length) {
    return (
      <Quiet>
        Nothing exposed so far. Breach indexes, open ports, mail spoofing checks and photo metadata all report here. Expand emails, domains and IP addresses on the board
        to run them.
      </Quiet>
    );
  }

  const worst = ORDER.find((s) => counts[s]);
  const onResults = new Set(d.findings.map((r) => r.entity.id)).size;

  return (
    <div className="flex flex-col gap-10">
      {d.findings.length > 0 && (
        <section>
          <p className="display-soft text-[21px] leading-[30px] text-ink">
            {d.findings.length} {d.findings.length === 1 ? "finding" : "findings"} on {onResults} {onResults === 1 ? "result" : "results"}.
            {worst && <span className="text-ink-2"> The worst is rated {SEVERITY_LABEL[worst].toLowerCase()}.</span>}
          </p>
          <div className="mt-4 flex flex-wrap items-center gap-[3px]" aria-label="Findings by severity">
            {d.findings.map((r, i) => (
              <motion.button
                key={r.key}
                title={`${SEVERITY_LABEL[r.finding.severity]}: ${r.finding.label}`}
                aria-label={`${SEVERITY_LABEL[r.finding.severity]}: ${r.finding.label}`}
                onClick={() => onSelect(r.entity.id)}
                initial={{ opacity: 0, scale: 0 }}
                animate={{ opacity: 1, scale: 1 }}
                whileHover={{ scale: 1.25 }}
                transition={{ type: "spring", stiffness: 600, damping: 24, delay: 0.1 + i * 0.03 }}
                className="block h-[14px] w-[22px] rounded-[3px]"
                style={{
                  background: `var(--sev-${r.finding.severity})`,
                  boxShadow: r.entity.id === selectedId ? "0 0 0 2px var(--slab), 0 0 0 3px var(--mint-2)" : undefined,
                }}
              />
            ))}
          </div>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-small text-ink-3">
            {ORDER.filter((s) => counts[s]).map((s) => (
              <span key={s} className="inline-flex items-center gap-1.5">
                <span className="block h-[7px] w-[7px] rounded-[2px]" style={{ background: `var(--sev-${s})` }} />
                <span className="tabular-nums text-ink-2">{counts[s]}</span> {SEVERITY_LABEL[s].toLowerCase()}
              </span>
            ))}
          </div>
        </section>
      )}

      {d.breaches.length > 0 && (
        <section>
          <SectionTitle count={d.breaches.length}>Breaches</SectionTitle>
          <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))" }}>
            {d.breaches.map((b, i) => (
              <BreachCard key={b.id} breach={b} doc={doc} index={i} selected={b.id === selectedId} onSelect={onSelect} />
            ))}
          </div>
        </section>
      )}

      {d.services.length > 0 && (
        <section>
          <SectionTitle count={d.services.length}>Exposed services</SectionTitle>
          <div className="-mx-3 flex flex-col">
            {d.services.map((s) => (
              <ServiceRow key={s.id} service={s} doc={doc} selected={s.id === selectedId} onSelect={onSelect} />
            ))}
          </div>
        </section>
      )}

      {d.findings.length > 0 && (
        <section>
          <SectionTitle count={d.findings.length}>Every finding, worst first</SectionTitle>
          <div className="-mx-3 flex flex-col">
            {d.findings.map((r) => (
              <FindingLine key={r.key} row={r} selected={r.entity.id === selectedId} onSelect={onSelect} showSource />
            ))}
          </div>
        </section>
      )}
    </div>
  );
});

function splitList(v?: string): string[] {
  return v ? v.split(/\s*[,;]\s*/).filter(Boolean) : [];
}

const BreachCard = memo(function BreachCard({
  breach: b,
  doc,
  index,
  selected,
  onSelect,
}: {
  breach: Entity;
  doc: CaseDoc;
  index: number;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const year = yearOf(b);
  const classes = splitList(b.props?.exposed ?? b.props?.data_classes ?? b.props?.data);
  const emails = neighbours(doc, b.id).filter((n) => n.type === "email");
  const sev = topSeverity(b);
  const serious = sev != null && SEVERITY_RANK[sev] >= SEVERITY_RANK.high;
  return (
    <motion.div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      onClick={() => onSelect(b.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(b.id);
        }
      }}
      initial={{ opacity: 0, y: 14, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 380, damping: 28, delay: index * 0.05 }}
      className={cn(
        "relative cursor-default overflow-hidden rounded-card border p-4 transition-[border-color,box-shadow] duration-200",
        selected
          ? "border-mint-2 bg-plate-hi shadow-bloom"
          : serious
            ? "border-[rgba(255,107,98,.4)] bg-[#1a1312] hover:shadow-bloom-alarm"
            : "border-wire-hi bg-plate hover:shadow-float"
      )}
    >
      <div className="flex items-start gap-3">
        <TypeTile type="breach" size={36} state={selected ? "selected" : serious ? "alarm" : "idle"} />
        <div className="min-w-0 flex-1">
          <div className="display-soft truncate text-h3 text-ink">{b.label}</div>
          <div className="text-small text-ink-3">{year ? `Breached in ${year}` : "Date not published"}</div>
        </div>
        {sev && <SeverityPill value={sev} />}
      </div>
      {classes.length > 0 && (
        <div className="mt-3.5">
          <div className="text-micro text-ink-3">What leaked</div>
          <div className="mt-1.5 flex flex-wrap gap-1">
            {classes.map((c) => (
              <span key={c} className="rounded-[6px] border border-wire-hi bg-plate-hi px-1.5 py-[1px] text-small text-ink-2">
                {c}
              </span>
            ))}
          </div>
        </div>
      )}
      {emails.length > 0 && (
        <div className="mt-3.5">
          <div className="text-micro text-ink-3">Found for</div>
          <div className="mt-1 flex flex-col items-start">
            {emails.map((e) => (
              <button
                key={e.id}
                onClick={(ev) => {
                  ev.stopPropagation();
                  onSelect(e.id);
                }}
                className="ident max-w-full truncate text-small text-ink transition-colors hover:text-mint"
              >
                {e.value}
              </button>
            ))}
          </div>
        </div>
      )}
    </motion.div>
  );
});

const ServiceRow = memo(function ServiceRow({
  service: s,
  doc,
  selected,
  onSelect,
}: {
  service: Entity;
  doc: CaseDoc;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const ports = splitList(s.props?.ports);
  const host = neighbours(doc, s.id).find((n) => n.type === "ip" || n.type === "domain");
  const extra = s.props?.server ?? s.props?.product;
  return (
    <button
      onClick={() => onSelect(s.id)}
      aria-pressed={selected}
      className={cn("group flex w-full items-center gap-3 rounded-tile px-3 py-2.5 text-left transition-colors", selected ? "bg-plate-hi" : "hover:bg-plate")}
    >
      <TypeTile type="service" size={32} state={tileState(s, selected)} />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="text-body text-ink">{s.label}</span>
          {host && <span className="ident truncate text-small text-ink-3">on {host.value}</span>}
        </span>
        {extra && <span className="block truncate text-small text-ink-3">{extra}</span>}
      </span>
      {ports.length > 0 && (
        <span className="flex flex-none flex-wrap justify-end gap-1">
          {ports.map((p) => (
            <span key={p} className="ident rounded-[6px] border border-wire-hi bg-plate-hi px-1.5 py-px text-micro text-ink-2">
              {p}
            </span>
          ))}
        </span>
      )}
      <ConfidenceBadge value={s.confidence} compact />
    </button>
  );
});
