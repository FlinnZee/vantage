import { useGraph } from "../store/graph";
import { ENTITY_COLOR, ENTITY_LABEL } from "../lib/entityStyle";

export default function TableView() {
  const entities = useGraph((s) => s.entities).filter((e) => e.type !== "seed");
  const select = useGraph((s) => s.select);
  const selectedId = useGraph((s) => s.selectedId);

  return (
    <div data-ui className="h-full overflow-auto rounded-2xl neu-inset">
      <table className="w-full border-collapse text-[13px]">
        <thead className="sticky top-0 z-10 bg-bg-raised/90 backdrop-blur">
          <tr className="text-left text-[11px] uppercase tracking-wide text-ink-faint">
            <Th>Type</Th>
            <Th>Label</Th>
            <Th>Value</Th>
            <Th>Source</Th>
            <Th>Findings</Th>
          </tr>
        </thead>
        <tbody>
          {entities.map((e) => (
            <tr
              key={e.id}
              onClick={() => select(e.id)}
              className={
                "cursor-pointer border-t border-line transition-colors hover:bg-white/[0.03] " +
                (selectedId === e.id ? "bg-white/[0.04]" : "")
              }
            >
              <td className="px-4 py-2.5">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: ENTITY_COLOR[e.type] }} />
                  <span className="text-ink-dim">{ENTITY_LABEL[e.type]}</span>
                </span>
              </td>
              <td className="px-4 py-2.5 text-ink">{e.label}</td>
              <td className="px-4 py-2.5 font-mono text-[12px] text-ink-dim">{e.value}</td>
              <td className="px-4 py-2.5 text-ink-faint">{e.source ?? "—"}</td>
              <td className="px-4 py-2.5">
                {e.findings?.length ? (
                  <span className="rounded-md bg-[var(--ent-breach)]/15 px-1.5 py-0.5 text-[11px] font-semibold text-[var(--ent-breach)]">
                    {e.findings.length}
                  </span>
                ) : (
                  <span className="text-ink-faint">—</span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-4 py-3 font-medium">{children}</th>;
}
