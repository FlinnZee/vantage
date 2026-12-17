import { useEffect, useState } from "react";
import { useGraph, type Screen } from "../store/graph";
import { ENTITY_COLOR, ENTITY_LABEL, LEGEND_ORDER } from "../lib/entityStyle";
import { fetchSources } from "../engine/api";
import { checkForUpdate, openExternal, type UpdateInfo } from "../engine/update";
import { APP_VERSION } from "../version";
import { Mail, User, Phone, Server, Globe, Image, Graph, Download, Owl } from "./Icons";

interface Launch {
  label: string;
  sub: string;
  screen: Screen;
  icon: (p: { className?: string }) => JSX.Element;
}

const LAUNCH: Launch[] = [
  { label: "Email", sub: "breach + provider", screen: "email", icon: Mail },
  { label: "Username", sub: "~69 sites + GitHub", screen: "username", icon: User },
  { label: "Phone", sub: "carrier + region", screen: "phone", icon: Phone },
  { label: "IP", sub: "geo + ports + CVEs", screen: "ip", icon: Server },
  { label: "Domain", sub: "DNS + subdomains", screen: "domain", icon: Globe },
  { label: "Image", sub: "EXIF geoint", screen: "image", icon: Image },
];

export default function DashboardView() {
  const setScreen = useGraph((s) => s.setScreen);
  const online = useGraph((s) => s.backendOnline);
  const [sources, setSources] = useState<number | null>(null);
  const [upd, setUpd] = useState<UpdateInfo | null>(null);

  useEffect(() => {
    fetchSources().then((s) => setSources(s.length || null));
    checkForUpdate().then(setUpd);
  }, [online]);

  return (
    <div className="h-full overflow-y-auto rounded-2xl neu-inset p-6">
      <div className="mx-auto flex max-w-[940px] flex-col gap-5">
        {/* hero */}
        <div className="flex items-center gap-4">
          <div className="neu flex h-14 w-14 items-center justify-center rounded-2xl">
            <Owl className="h-7 w-7 text-accent" />
          </div>
          <div>
            <div className="text-[22px] font-semibold text-ink">Vantage</div>
            <div className="text-[13px] text-ink-dim">
              Drop a seed. Every source links into one investigation graph.
            </div>
          </div>
        </div>

        {upd?.hasUpdate && (
          <button
            onClick={() => openExternal(upd.url)}
            className="glass flex items-center gap-3 rounded-2xl border border-[var(--accent-dim)] px-5 py-3.5 text-left transition-all hover:shadow-glow"
          >
            <Download className="h-5 w-5 text-accent" />
            <div>
              <div className="text-[13px] text-ink">Update available — v{upd.latest}</div>
              <div className="text-[12px] text-ink-dim">You're on v{upd.current}. Click to open the download page.</div>
            </div>
            <span className="ml-auto text-[12px] text-accent">Download →</span>
          </button>
        )}

        {/* stat row */}
        <div className="grid grid-cols-3 gap-3">
          <Stat
            label="Backend"
            value={online === null ? "checking…" : online ? "live" : "mock mode"}
            accent={online === true}
            warn={online === false}
          />
          <Stat label="Sources" value={sources ? String(sources) : online ? "…" : "—"} />
          <Stat label="Version" value={`v${APP_VERSION}`} />
        </div>

        {/* quick launch */}
        <div className="flex flex-col gap-2">
          <div className="text-[11px] font-medium tracking-wide text-ink-faint">QUICK LAUNCH</div>
          <div className="grid grid-cols-3 gap-3">
            {LAUNCH.map((l) => {
              const Icon = l.icon;
              return (
                <button
                  key={l.label}
                  onClick={() => setScreen(l.screen)}
                  className="group glass flex items-center gap-3 rounded-2xl px-4 py-3.5 text-left transition-all hover:shadow-glow"
                >
                  <div className="neu flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl">
                    <Icon className="h-5 w-5 text-accent" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[13.5px] text-ink">{l.label}</div>
                    <div className="truncate text-[11.5px] text-ink-faint">{l.sub}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* full investigation */}
        <button
          onClick={() => setScreen("investigation")}
          className="neu flex items-center gap-3 rounded-2xl px-5 py-4 text-left transition-all hover:shadow-glow"
        >
          <Graph className="h-6 w-6 text-accent" />
          <div>
            <div className="text-[14px] text-ink">Full investigation</div>
            <div className="text-[12px] text-ink-dim">
              Auto-detect any seed and fan out across every source on the graph.
            </div>
          </div>
          <span className="ml-auto text-[13px] text-accent">Open →</span>
        </button>

        {/* legend */}
        <div className="flex flex-col gap-2">
          <div className="text-[11px] font-medium tracking-wide text-ink-faint">ENTITY TYPES</div>
          <div className="flex flex-wrap gap-2">
            {LEGEND_ORDER.map((t) => (
              <span key={t} className="glass flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[11.5px] text-ink-dim">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: ENTITY_COLOR[t] }} />
                {ENTITY_LABEL[t]}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, accent, warn }: { label: string; value: string; accent?: boolean; warn?: boolean }) {
  const color = accent ? "text-accent" : warn ? "text-[var(--ent-crypto)]" : "text-ink";
  return (
    <div className="glass flex flex-col gap-1 rounded-2xl px-4 py-3">
      <div className="text-[11px] tracking-wide text-ink-faint">{label.toUpperCase()}</div>
      <div className={"font-mono text-[15px] " + color}>{value}</div>
    </div>
  );
}
