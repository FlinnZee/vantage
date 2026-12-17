import { useGraph } from "../store/graph";
import { Graph, Table, Fit, Layout, Download } from "./Icons";

export default function Toolbar() {
  const view = useGraph((s) => s.view);
  const setView = useGraph((s) => s.setView);
  const hasData = useGraph((s) => s.entities.length > 0);

  const relayout = () =>
    window.dispatchEvent(new CustomEvent("vantage:relayout"));
  const fit = () => window.dispatchEvent(new CustomEvent("vantage:fit"));

  return (
    <div className="flex items-center justify-between">
      <div className="glass flex items-center gap-0.5 rounded-xl p-1">
        <Seg active={view === "graph"} onClick={() => setView("graph")} icon={<Graph className="h-4 w-4" />}>
          Graph
        </Seg>
        <Seg active={view === "table"} onClick={() => setView("table")} icon={<Table className="h-4 w-4" />}>
          Table
        </Seg>
        <div className="mx-1 h-5 w-px bg-white/5" />
        <Seg onClick={fit} disabled={!hasData} icon={<Fit className="h-4 w-4" />}>
          Fit
        </Seg>
        <Seg onClick={relayout} disabled={!hasData} icon={<Layout className="h-4 w-4" />}>
          Re-layout
        </Seg>
      </div>

      <button
        disabled={!hasData}
        className="neu flex items-center gap-2 rounded-xl px-3.5 py-2 text-[13px] text-ink transition-all hover:text-accent disabled:opacity-40"
      >
        <Download className="h-4 w-4" />
        Export report
      </button>
    </div>
  );
}

function Seg({
  children,
  icon,
  active,
  disabled,
  onClick,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={
        "flex items-center gap-2 rounded-lg px-3 py-1.5 text-[13px] transition-all disabled:opacity-40 " +
        (active ? "neu text-ink shadow-neu-sm" : "text-ink-dim hover:text-ink")
      }
    >
      {icon}
      {children}
    </button>
  );
}
