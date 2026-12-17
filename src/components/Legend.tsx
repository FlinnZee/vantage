import { ENTITY_COLOR, ENTITY_LABEL, LEGEND_ORDER } from "../lib/entityStyle";

export default function Legend() {
  return (
    <div className="glass pointer-events-auto flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl px-3.5 py-2.5">
      {LEGEND_ORDER.map((t) => (
        <span key={t} className="flex items-center gap-2 text-[11.5px] text-ink-dim">
          <span
            className="h-2.5 w-2.5 rounded-full"
            style={{ backgroundColor: ENTITY_COLOR[t], boxShadow: `0 0 8px -1px ${ENTITY_COLOR[t]}` }}
          />
          {ENTITY_LABEL[t]}
        </span>
      ))}
    </div>
  );
}
