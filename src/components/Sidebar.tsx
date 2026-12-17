import { Dashboard, Graph, Mail, User, Phone, Server, Globe, Image, Settings, Owl } from "./Icons";
import { useGraph } from "../store/graph";

interface NavItem {
  label: string;
  icon: (p: { className?: string }) => JSX.Element;
  active?: boolean;
}

const WORKSPACE: NavItem[] = [
  { label: "Dashboard", icon: Dashboard },
  { label: "Investigation", icon: Graph, active: true },
];
const LOOKUPS: NavItem[] = [
  { label: "Email", icon: Mail },
  { label: "Username", icon: User },
  { label: "Phone", icon: Phone },
  { label: "IP / Network", icon: Server },
  { label: "Domain / DNS", icon: Globe },
  { label: "Image / EXIF", icon: Image },
];
const SYSTEM: NavItem[] = [{ label: "Settings", icon: Settings }];

function Group({ title, items }: { title: string; items: NavItem[] }) {
  return (
    <div className="px-3">
      <div className="px-2.5 pb-1.5 pt-4 text-[11px] font-medium tracking-wide text-ink-faint">
        {title}
      </div>
      <nav className="flex flex-col gap-0.5">
        {items.map((it) => {
          const Icon = it.icon;
          return (
            <button
              key={it.label}
              className={
                "group flex items-center gap-3 rounded-xl px-2.5 py-2 text-[13px] transition-all " +
                (it.active
                  ? "neu text-ink shadow-neu-sm"
                  : "text-ink-dim hover:bg-white/[0.03] hover:text-ink")
              }
            >
              <Icon
                className={
                  it.active ? "h-[18px] w-[18px] text-accent" : "h-[18px] w-[18px]"
                }
              />
              <span>{it.label}</span>
              {it.active && (
                <span className="ml-auto h-1.5 w-1.5 rounded-full bg-accent dot-glow" />
              )}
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
      <div className="flex items-center gap-2.5 px-5 pb-1 pt-5">
        <div className="neu flex h-9 w-9 items-center justify-center rounded-xl">
          <Owl className="h-5 w-5 text-accent" />
        </div>
        <div>
          <div className="text-[15px] font-semibold leading-none text-ink">Vantage</div>
          <div className="mt-1 text-[11px] leading-none text-ink-faint">OSINT workbench</div>
        </div>
      </div>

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
        <span>v1.0.0</span>
        <span>
          by <span className="font-mono text-ink-dim">dr.v0id</span>
        </span>
      </div>
    </aside>
  );
}
