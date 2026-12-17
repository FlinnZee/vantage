import { useEffect } from "react";
import Sidebar from "./components/Sidebar";
import TopBar from "./components/TopBar";
import Toolbar from "./components/Toolbar";
import GraphCanvas from "./components/GraphCanvas";
import TableView from "./components/TableView";
import DetailsPanel from "./components/DetailsPanel";
import EmptyState from "./components/EmptyState";
import Legend from "./components/Legend";
import { useGraph } from "./store/graph";

export default function App() {
  const status = useGraph((s) => s.status);
  const view = useGraph((s) => s.view);
  const hasData = useGraph((s) => s.entities.length > 0);
  const pingBackend = useGraph((s) => s.pingBackend);

  useEffect(() => {
    pingBackend();
  }, [pingBackend]);

  return (
    <div className="flex h-full w-full gap-3 p-3">
      <Sidebar />

      <main className="flex min-w-0 flex-1 flex-col gap-3">
        <TopBar />
        <Toolbar />

        <div className="relative min-h-0 flex-1 overflow-hidden rounded-2xl neu-inset">
          {status === "idle" && !hasData ? (
            <EmptyState />
          ) : view === "table" ? (
            <div className="h-full p-3">
              <TableView />
            </div>
          ) : (
            <GraphCanvas />
          )}

          {status === "running" && <ScanOverlay />}

          {hasData && view === "graph" && (
            <div className="pointer-events-none absolute bottom-3 left-3 right-16 flex justify-start">
              <Legend />
            </div>
          )}
        </div>
      </main>

      <DetailsPanel />
    </div>
  );
}

function ScanOverlay() {
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
      <div className="glass-strong flex items-center gap-3 rounded-2xl px-5 py-3.5 shadow-neu">
        <span className="relative flex h-3 w-3">
          <span className="absolute inline-flex h-full w-full rounded-full bg-accent opacity-60" style={{ animation: "pulse-ring 1.2s ease-out infinite" }} />
          <span className="relative inline-flex h-3 w-3 rounded-full bg-accent dot-glow" />
        </span>
        <span className="text-[13px] text-ink">Querying sources…</span>
      </div>
    </div>
  );
}
