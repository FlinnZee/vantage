import { Dashboard, Graph, Mail, User, Phone, Server, Globe, Image, Settings, Owl } from "./Icons";
import { useGraph, type Screen } from "../store/graph";
import { APP_VERSION } from "../version";

interface NavItem {
  label: string;
  screen: Screen;
  icon: (p: { className?: string }) => JSX.Element;
}

const WORKSPACE: NavItem[] = [
  { label: "Dashboard", screen: "dashboard", icon: Dashboard },
  { label: "Investigation", screen: "investigation", icon: Graph },
];
const LOOKUPS: NavItem[] = [
  { label: "Email", screen: "email", icon: Mail },
  { label: "Username", screen: "username", icon: User },
  { label: "Phone", screen: "phone", icon: Phone },
  { label: "IP / Network", screen: "ip", icon: Server },
  { label: "Domain / DNS", screen: "domain", icon: Globe },
  { label: "Image / EXIF", screen: "image", icon: Image },
];
const SYSTEM: NavItem[] = [{ label: "Settings", screen: "settings", icon: Settings }];

function Group({ title, items }: { title: string; items: NavItem[] }) {
  const current = useGraph((s) => s.screen);
  const setScreen = useGraph((s) => s.setScreen);
  return (
    <div className="px-3">
      <div className="px-2.5 pb-1.5 pt-4 text-[11px] font-medium tracking-wide text-ink-faint">
        {title}
      </div>
      <nav className="flex flex-col gap-0.5">
        {items.map((it) => {
          const Icon = it.icon;
          const active = current === it.screen;
          return (
            <button
              key={it.label}
              onClick={() => setScreen(it.screen)}
              className={
                "group flex items-center gap-3 rounded-xl px-2.5 py-2 text-[13px] transition-all " +
                (active
                  ? "neu text-ink shadow-neu-sm"
                  : "text-ink-dim hover:bg-white/[0.03] hover:text-ink")
              }
            >
              <Icon className={active ? "h-[18px] w-[18px] text-accent" : "h-[18px] w-[18px]"} />
              <span>{it.label}</span>
              {active && <span className="ml-auto h-1.5 w-1.5 rounded-full bg-accent dot-glow" />}
            </button>
          );
        })}
      </nav>
    </div>
  );
}

export default function Sidebar() {
  const online = useGraph((s) => s.backendOnline);
  const status =
    online === null ? { text: "checking…", cls: "text-ink-faint", pct: 40 }
    : online ? { text: "live", cls: "text-accent", pct: 100 }
    : { text: "mock mode", cls: "text-[var(--ent-crypto)]", pct: 60 };

  return (
    <aside className="glass flex w-[236px] flex-shrink-0 flex-col rounded-2xl">
      <button
        onClick={() => useGraph.getState().setScreen("dashboard")}
        className="flex items-center gap-2.5 px-5 pb-1 pt-5 text-left"
      >
        <div className="neu flex h-9 w-9 items-center justify-center rounded-xl">
          <Owl className="h-5 w-5 text-accent" />
        </div>
        <div>
          <div className="text-[15px] font-semibold leading-none text-ink">Vantage</div>
          <div className="mt-1 text-[11px] leading-none text-ink-faint">OSINT workbench</div>
        </div>
      </button>

      <div className="flex-1 overflow-y-auto pb-4">
        <Group title="WORKSPACE" items={WORKSPACE} />
        <Group title="LOOKUPS" items={LOOKUPS} />
        <Group title="SYSTEM" items={SYSTEM} />
      </div>

      <div className="m-3 rounded-xl neu-inset px-3.5 py-3">
        <div className="flex items-center justify-between text-[12px]">
          <span className="text-ink-dim">Backend</span>
          <span className={"font-mono " + status.cls}>{status.text}</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-black/40">
          <div
            className={"h-full rounded-full " + (online === false ? "bg-[var(--ent-crypto)]" : "bg-accent")}
            style={{ width: `${status.pct}%`, boxShadow: "0 0 12px var(--accent-glow)" }}
          />
        </div>
      </div>

      <div className="flex items-center justify-between px-5 pb-4 text-[11px] text-ink-faint">
        <span>v{APP_VERSION}</span>
        <span>
          by <span className="font-mono text-ink-dim">dr.v0id</span>
        </span>
      </div>
    </aside>
  );
}
