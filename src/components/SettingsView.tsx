import { useEffect, useState } from "react";
import { useGraph } from "../store/graph";
import { BASE, fetchSources, type SourceInfo } from "../engine/api";
import { checkForUpdate, openExternal, type UpdateInfo } from "../engine/update";
import { APP_VERSION, REPO, RELEASES_URL } from "../version";
import { Owl, Download, Server, Globe } from "./Icons";

export default function SettingsView() {
  const online = useGraph((s) => s.backendOnline);
  const pingBackend = useGraph((s) => s.pingBackend);
  const [sources, setSources] = useState<SourceInfo[]>([]);
  const [upd, setUpd] = useState<UpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    fetchSources().then(setSources);
  }, [online]);

  const check = async () => {
    setChecking(true);
    setUpd(await checkForUpdate());
    setChecking(false);
  };

  return (
    <div className="h-full overflow-y-auto rounded-2xl neu-inset p-6">
      <div className="mx-auto flex max-w-[760px] flex-col gap-4">
        {/* about */}
        <Card>
          <div className="flex items-center gap-4">
            <div className="neu flex h-12 w-12 items-center justify-center rounded-2xl">
              <Owl className="h-6 w-6 text-accent" />
            </div>
            <div>
              <div className="text-[16px] font-semibold text-ink">Vantage</div>
              <div className="text-[12.5px] text-ink-dim">
                OSINT link-analysis workbench · v{APP_VERSION}
              </div>
            </div>
            <div className="ml-auto text-right text-[12px]">
              <div className="text-ink-faint">built by</div>
              <div className="font-mono text-accent">dr.v0id</div>
            </div>
          </div>
          <div className="mt-3 flex gap-2">
            <LinkBtn onClick={() => openExternal(`https://github.com/${REPO}`)}>Repository</LinkBtn>
            <LinkBtn onClick={() => openExternal(RELEASES_URL)}>Releases</LinkBtn>
          </div>
        </Card>

        {/* updates */}
        <Card>
          <Head icon={Download} title="Updates" />
          <div className="flex items-center gap-3">
            <button
              onClick={check}
              disabled={checking}
              className="neu rounded-xl px-4 py-2 text-[12.5px] text-accent transition-all hover:shadow-glow disabled:opacity-40"
            >
              {checking ? "Checking…" : "Check for updates"}
            </button>
            <div className="text-[12.5px] text-ink-dim">
              {!upd ? (
                `Current version v${APP_VERSION}`
              ) : upd.error ? (
                <span className="text-[var(--ent-crypto)]">Couldn't check: {upd.error}</span>
              ) : upd.hasUpdate ? (
                <span className="text-accent">Update available — v{upd.latest}</span>
              ) : (
                `You're on the latest version (v${upd.current})`
              )}
            </div>
          </div>
          {upd?.hasUpdate && (
            <button
              onClick={() => openExternal(upd.url)}
              className="mt-3 glass flex items-center gap-2 self-start rounded-xl px-3.5 py-2 text-[12.5px] text-accent transition-all hover:shadow-glow"
            >
              <Download className="h-[16px] w-[16px]" />
              Download v{upd.latest}
            </button>
          )}
        </Card>

        {/* backend */}
        <Card>
          <Head icon={Server} title="Backend" />
          <div className="flex items-center justify-between text-[12.5px]">
            <span className="text-ink-dim">Endpoint</span>
            <span className="font-mono text-ink-dim">{BASE}</span>
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[12.5px]">
            <span className="text-ink-dim">Status</span>
            <span className={"font-mono " + (online ? "text-accent" : online === false ? "text-[var(--ent-crypto)]" : "text-ink-faint")}>
              {online === null ? "checking…" : online ? "live" : "mock mode"}
            </span>
          </div>
          <button
            onClick={pingBackend}
            className="mt-3 neu self-start rounded-xl px-4 py-2 text-[12.5px] text-ink transition-all hover:text-accent"
          >
            Re-check
          </button>
        </Card>

        {/* sources */}
        <Card>
          <Head icon={Globe} title={`Sources${sources.length ? ` (${sources.length})` : ""}`} />
          {sources.length === 0 ? (
            <div className="text-[12.5px] text-ink-faint">
              {online === false ? "Backend offline — source list unavailable." : "Loading…"}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {sources.map((s, i) => (
                <div key={`${s.id}-${i}`} className="glass flex items-center gap-2 rounded-xl px-3 py-2">
                  <span className="h-2 w-2 rounded-full bg-accent" />
                  <span className="text-[12.5px] text-ink">{s.source}</span>
                  <span className="ml-auto font-mono text-[10.5px] text-ink-faint">{s.accepts.join(", ")}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="glass flex flex-col rounded-2xl px-5 py-4">{children}</div>;
}

function Head({ icon: Icon, title }: { icon: (p: { className?: string }) => JSX.Element; title: string }) {
  return (
    <div className="mb-3 flex items-center gap-2.5">
      <Icon className="h-[18px] w-[18px] text-accent" />
      <span className="text-[13.5px] font-medium text-ink">{title}</span>
    </div>
  );
}

function LinkBtn({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className="glass rounded-xl px-3 py-1.5 text-[12px] text-ink-dim transition-all hover:text-accent"
    >
      {children}
    </button>
  );
}
