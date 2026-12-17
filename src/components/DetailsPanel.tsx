import { useGraph } from "../store/graph";
import { ENTITY_COLOR, ENTITY_LABEL } from "../lib/entityStyle";
import type { Entity, Severity } from "../engine/types";
import { Copy, Map } from "./Icons";

const SEV_COLOR: Record<Severity, string> = {
  low: "#8b9bb4",
  medium: "#f5a623",
  high: "#fb923c",
  critical: "#ff4d5e",
};

export default function DetailsPanel() {
  const selectedId = useGraph((s) => s.selectedId);
  const entities = useGraph((s) => s.entities);
  const expand = useGraph((s) => s.expand);
  const entity = entities.find((e) => e.id === selectedId) ?? null;

  return (
    <aside className="glass flex w-[316px] flex-shrink-0 flex-col rounded-2xl">
      <div className="border-b border-line px-5 py-4">
        <div className="text-[11px] font-medium tracking-wide text-ink-faint">DETAILS</div>
      </div>
      {entity ? <Body entity={entity} onExpand={() => expand(entity.id)} /> : <Empty />}
    </aside>
  );
}

function Empty() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 text-center">
      <div className="neu mb-4 flex h-12 w-12 items-center justify-center rounded-2xl">
        <span className="h-2 w-2 rounded-full bg-ink-faint" />
      </div>
      <p className="text-[13px] text-ink-dim">Select a node to inspect its</p>
      <p className="text-[13px] text-ink-dim">relationships and findings.</p>
    </div>
  );
}

function Body({ entity, onExpand }: { entity: Entity; onExpand: () => void }) {
  const color = ENTITY_COLOR[entity.type];
  const isLoc = entity.type === "location";
  return (
    <div className="flex-1 overflow-y-auto px-5 py-4">
      <div className="flex items-center gap-2.5">
        <span
          className="h-3 w-3 rounded-full"
          style={{ backgroundColor: color, boxShadow: `0 0 10px -1px ${color}` }}
        />
        <span className="text-[12px] uppercase tracking-wide" style={{ color }}>
          {ENTITY_LABEL[entity.type]}
        </span>
      </div>

      <h2 className="mt-2 break-words font-mono text-[17px] leading-tight text-ink">
        {entity.label}
      </h2>

      <button
        onClick={() => navigator.clipboard?.writeText(entity.value)}
        className="mt-3 flex items-center gap-2 rounded-lg neu-inset px-3 py-2 text-[12px] text-ink-dim transition-colors hover:text-ink"
      >
        <Copy className="h-3.5 w-3.5" />
        <span className="truncate">{entity.value}</span>
      </button>

      {entity.props && Object.keys(entity.props).length > 0 && (
        <Section title="RELATIONSHIPS">
          {Object.entries(entity.props).map(([k, v]) => (
            <Row key={k} k={k} v={v} />
          ))}
        </Section>
      )}

      {entity.findings && entity.findings.length > 0 && (
        <Section title="FINDINGS">
          {entity.findings.map((f, i) => (
            <div key={i} className="rounded-xl neu-inset px-3 py-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12px] text-ink">{f.label}</span>
                <span
                  className="rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                  style={{ color: SEV_COLOR[f.severity], backgroundColor: `${SEV_COLOR[f.severity]}1f` }}
                >
                  {f.severity}
                </span>
              </div>
              <div className="mt-1 font-mono text-[11.5px] text-ink-dim">{f.value}</div>
              <div className="mt-1 text-[10.5px] text-ink-faint">via {f.source}</div>
            </div>
          ))}
        </Section>
      )}

      {isLoc && (
        <a
          href={`https://www.openstreetmap.org/?mlat=${entity.value.split(",")[0]}&mlon=${entity.value.split(",")[1]}#map=14/${entity.value}`}
          target="_blank"
          rel="noreferrer"
          className="mt-4 flex items-center justify-center gap-2 rounded-xl neu px-3 py-2.5 text-[13px] text-accent transition-all hover:shadow-glow"
        >
          <Map className="h-4 w-4" />
          Open in OpenStreetMap
        </a>
      )}

      {entity.type !== "seed" && (
        <button
          onClick={onExpand}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl neu px-3 py-2.5 text-[13px] text-ink transition-all hover:text-accent"
        >
          <span className="h-1.5 w-1.5 rounded-full bg-accent dot-glow" />
          Run transforms
        </button>
      )}
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mt-5">
      <div className="mb-2 text-[11px] font-medium tracking-wide text-ink-faint">{title}</div>
      <div className="flex flex-col gap-1.5">{children}</div>
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex items-start justify-between gap-3 px-1 py-1 text-[12.5px]">
      <span className="text-ink-faint">{k}</span>
      <span className="text-right font-mono text-ink-dim">{v}</span>
    </div>
  );
}
