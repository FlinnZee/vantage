import { useGraph } from "../store/graph";
import type { InputKind } from "../engine/types";
import { ArrowUp, Search } from "./Icons";

const KINDS: { id: InputKind; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "domain", label: "Domain" },
  { id: "ip", label: "IP" },
  { id: "email", label: "E-mail" },
  { id: "username", label: "Username" },
  { id: "phone", label: "Phone" },
  { id: "crypto", label: "Crypto" },
];

export default function TopBar() {
  const { query, kind, status, setQuery, setKind, run } = useGraph();
  const running = status === "running";

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        {/* search pill */}
        <form
          className="neu-inset flex h-12 flex-1 items-center gap-3 rounded-2xl px-4"
          onSubmit={(e) => {
            e.preventDefault();
            run();
          }}
        >
          <Search className="h-[18px] w-[18px] text-ink-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Enter a domain, IP, e-mail, username, phone or crypto address…"
            className="h-full flex-1 bg-transparent font-mono text-[13px] text-ink outline-none placeholder:text-ink-faint"
            spellCheck={false}
            autoComplete="off"
          />
          <button
            type="submit"
            disabled={running || !query.trim()}
            className="neu flex h-8 w-8 items-center justify-center rounded-xl text-accent transition-all hover:shadow-glow disabled:opacity-40"
            aria-label="Run investigation"
          >
            <ArrowUp className="h-[18px] w-[18px]" />
          </button>
        </form>

        {/* type tabs */}
        <div className="glass flex items-center gap-0.5 rounded-2xl p-1">
          {KINDS.map((k) => (
            <button
              key={k.id}
              onClick={() => setKind(k.id)}
              className={
                "rounded-xl px-3 py-1.5 text-[12px] transition-all " +
                (kind === k.id
                  ? "neu text-ink shadow-neu-sm"
                  : "text-ink-dim hover:text-ink")
              }
            >
              {k.label}
            </button>
          ))}
        </div>
      </div>

      <StatusLine />
    </div>
  );
}

function StatusLine() {
  const status = useGraph((s) => s.status);
  const entities = useGraph((s) => s.entities);
  const sources = useGraph((s) => s.sourcesQueried);
  const findings = entities.reduce((n, e) => n + (e.findings?.length ?? 0), 0);
  const count = entities.filter((e) => e.type !== "seed").length;

  const dot =
    status === "running"
      ? "bg-accent animate-pulse"
      : status === "complete"
        ? "bg-accent dot-glow"
        : status === "error"
          ? "bg-[var(--ent-breach)]"
          : "bg-ink-faint";
  const word =
    status === "running" ? "Running" : status === "complete" ? "Complete" : status === "error" ? "Error" : "Idle";

  return (
    <div className="flex items-center gap-5 px-1 text-[12px] text-ink-dim">
      <span className="flex items-center gap-2">
        <span className={"h-2 w-2 rounded-full " + dot} />
        {word}
      </span>
      <Stat n={count} label="entities" />
      <Stat n={findings} label="findings" accent={findings > 0} />
      <Stat n={sources} label="sources queried" />
    </div>
  );
}

function Stat({ n, label, accent }: { n: number; label: string; accent?: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={"font-mono text-[13px] " + (accent ? "text-[var(--ent-breach)]" : "text-ink")}>
        {n}
      </span>
      {label}
    </span>
  );
}
