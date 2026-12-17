import { useEffect } from "react";
import Sidebar from "./components/Sidebar";
import TopBar from "./components/TopBar";
import Toolbar from "./components/Toolbar";
import GraphCanvas from "./components/GraphCanvas";
import TableView from "./components/TableView";
import DetailsPanel from "./components/DetailsPanel";
import EmptyState from "./components/EmptyState";
import Legend from "./components/Legend";
import DashboardView from "./components/DashboardView";
import LookupView from "./components/LookupView";
import ImageView from "./components/ImageView";
import SettingsView from "./components/SettingsView";
import { useGraph } from "./store/graph";

export default function App() {
  const screen = useGraph((s) => s.screen);
  const watchBackend = useGraph((s) => s.watchBackend);

  useEffect(() => {
    watchBackend();
  }, [watchBackend]);

  return (
    <div className="flex h-full w-full gap-3 p-3">
      <Sidebar />

      {screen === "investigation" ? (
        <>
          <main className="flex min-w-0 flex-1 flex-col gap-3">
            <TopBar />
            <Toolbar />
            <InvestigationCanvas />
          </main>
          <DetailsPanel />
        </>
      ) : (
        <main className="flex min-w-0 flex-1 flex-col">
          {screen === "dashboard" && <DashboardView />}
          {screen === "settings" && <SettingsView />}
          {screen === "image" && <ImageView />}
          {(screen === "email" ||
            screen === "username" ||
            screen === "phone" ||
            screen === "ip" ||
            screen === "domain") && <LookupView kind={screen} />}
        </main>
      )}
    </div>
  );
}

function InvestigationCanvas() {
  const status = useGraph((s) => s.status);
  const view = useGraph((s) => s.view);
  const hasData = useGraph((s) => s.entities.length > 0);

  return (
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
