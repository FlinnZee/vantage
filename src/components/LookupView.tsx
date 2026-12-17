import { useState } from "react";
import { useGraph } from "../store/graph";
import type { Entity, InputKind } from "../engine/types";
import { ENTITY_COLOR, ENTITY_LABEL } from "../lib/entityStyle";
import { Mail, User, Phone, Server, Globe, Search, ArrowUp, Graph } from "./Icons";

type LookupKind = Extract<InputKind, "email" | "username" | "phone" | "ip" | "domain">;

interface Cfg {
  title: string;
  desc: string;
  example: string;
  icon: (p: { className?: string }) => JSX.Element;
}

const CFG: Record<LookupKind, Cfg> = {
  email: {
    title: "Email intelligence",
    desc: "Gravatar, mail provider, breach exposure and a derived username.",
    example: "name@example.com",
    icon: Mail,
  },
  username: {
    title: "Username footprint",
    desc: "Presence across ~69 sites, plus GitHub profile enrichment.",
    example: "torvalds",
    icon: User,
  },
  phone: {
    title: "Phone intelligence",
    desc: "Region, carrier and line type via libphonenumber.",
    example: "+14155552671",
    icon: Phone,
  },
  ip: {
    title: "IP intelligence",
    desc: "Geolocation, ISP / ASN, open ports, CVEs, reverse DNS and RDAP.",
    example: "8.8.8.8",
    icon: Server,
  },
  domain: {
    title: "Domain / DNS",
    desc: "A / MX records, subdomains via crt.sh and RDAP registration.",
    example: "example.com",
    icon: Globe,
  },
};

const SEV_COLOR: Record<string, string> = {
  critical: "var(--ent-breach)",
  high: "var(--ent-breach)",
  medium: "var(--ent-crypto)",
  low: "var(--ink-dim)",
};

export default function LookupView({ kind }: { kind: LookupKind }) {
  const cfg = CFG[kind];
  const Icon = cfg.icon;
  const [value, setValue] = useState("");

  const search = useGraph((s) => s.search);
  const setScreen = useGraph((s) => s.setScreen);
  const status = useGraph((s) => s.status);
  const entities = useGraph((s) => s.entities);
  const sources = useGraph((s) => s.sourcesQueried);
  const activeKind = useGraph((s) => s.kind);

  const running = status === "running";
  // only show results that belong to this lookup's run
  const mine = activeKind === kind;
  const results = mine ? entities.filter((e) => e.type !== "seed") : [];
  const findings = mine
    ? entities.flatMap((e) => (e.findings ?? []).map((f) => ({ ...f, on: e.label })))
    : [];

  const go = (v: string) => {
    const t = v.trim();
    if (!t) return;
    setValue(t);
    search(t, kind);
  };

  return (
    <div className="flex h-full flex-col gap-3">
      {/* header */}
      <div className="glass flex items-center gap-4 rounded-2xl px-5 py-4">
        <div className="neu flex h-12 w-12 items-center justify-center rounded-2xl">
          <Icon className="h-6 w-6 text-accent" />
        </div>
        <div className="min-w-0">
          <div className="text-[16px] font-semibold text-ink">{cfg.title}</div>
          <div className="text-[12.5px] text-ink-dim">{cfg.desc}</div>
        </div>
        {results.length > 0 && (
          <button
            onClick={() => setScreen("investigation")}
            className="neu ml-auto flex items-center gap-2 rounded-xl px-3.5 py-2 text-[12.5px] text-accent transition-all hover:shadow-glow"
          >
            <Graph className="h-[16px] w-[16px]" />
            Open in graph
          </button>
        )}
      </div>

      {/* input */}
      <form
        className="neu-inset flex h-12 items-center gap-3 rounded-2xl px-4"
        onSubmit={(e) => {
          e.preventDefault();
          go(value);
        }}
      >
        <Search className="h-[18px] w-[18px] text-ink-faint" />
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={cfg.example}
          className="h-full flex-1 bg-transparent font-mono text-[13px] text-ink outline-none placeholder:text-ink-faint"
          spellCheck={false}
          autoComplete="off"
        />
        <button
          type="submit"
          disabled={running || !value.trim()}
          className="neu flex h-8 w-8 items-center justify-center rounded-xl text-accent transition-all hover:shadow-glow disabled:opacity-40"
          aria-label="Run lookup"
        >
          <ArrowUp className="h-[18px] w-[18px]" />
        </button>
      </form>

      {/* body */}
      <div className="min-h-0 flex-1 overflow-y-auto rounded-2xl neu-inset p-4">
        {results.length === 0 && status !== "running" ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <div className="text-[13px] text-ink-dim">
              Enter {kind === "ip" ? "an" : "a"} {kind} to run every {cfg.title.toLowerCase()} source.
            </div>
            <button
              onClick={() => go(cfg.example)}
              className="glass rounded-xl px-3 py-1.5 font-mono text-[12px] text-ink-dim transition-all hover:text-accent"
            >
              try {cfg.example}
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex items-center gap-4 text-[12px] text-ink-dim">
              <span className="flex items-center gap-2">
                <span className={"h-2 w-2 rounded-full " + (running ? "bg-accent animate-pulse" : "bg-accent dot-glow")} />
                {running ? "Querying sources…" : "Complete"}
              </span>
              <span><span className="font-mono text-ink">{results.length}</span> entities</span>
              <span>
                <span className={"font-mono " + (findings.length ? "text-[var(--ent-breach)]" : "text-ink")}>
                  {findings.length}
                </span>{" "}
                findings
              </span>
              <span><span className="font-mono text-ink">{sources}</span> sources</span>
            </div>

            {findings.length > 0 && (
              <div className="flex flex-col gap-1.5">
                <div className="text-[11px] font-medium tracking-wide text-ink-faint">FINDINGS</div>
                {findings.map((f, i) => (
                  <div key={i} className="glass flex items-center gap-3 rounded-xl px-3.5 py-2.5">
                    <span
                      className="h-2 w-2 flex-shrink-0 rounded-full"
                      style={{ background: SEV_COLOR[f.severity] ?? "var(--ink-dim)" }}
                    />
                    <span className="text-[12.5px] text-ink">{f.label}</span>
                    <span className="truncate font-mono text-[12px] text-ink-dim">{f.value}</span>
                    <span className="ml-auto flex-shrink-0 text-[11px] text-ink-faint">{f.source}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <div className="text-[11px] font-medium tracking-wide text-ink-faint">ENTITIES</div>
              <div className="grid grid-cols-2 gap-2">
                {results.map((e) => (
                  <EntityCard key={e.id} e={e} />
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function EntityCard({ e }: { e: Entity }) {
  const color = ENTITY_COLOR[e.type] ?? "var(--ink-dim)";
  const props = Object.entries(e.props ?? {}).slice(0, 4);
  return (
    <div className="glass flex flex-col gap-2 rounded-xl px-3.5 py-3">
      <div className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ background: color }} />
        <span className="truncate text-[13px] text-ink" title={e.label}>{e.label}</span>
        <span className="ml-auto flex-shrink-0 rounded-md px-1.5 py-0.5 text-[10px]" style={{ background: "rgba(255,255,255,.04)", color }}>
          {ENTITY_LABEL[e.type] ?? e.type}
        </span>
      </div>
      {props.length > 0 && (
        <div className="flex flex-col gap-0.5">
          {props.map(([k, v]) => (
            <div key={k} className="flex gap-2 text-[11px]">
              <span className="text-ink-faint">{k}</span>
              <span className="truncate font-mono text-ink-dim" title={String(v)}>{String(v)}</span>
            </div>
          ))}
        </div>
      )}
      {e.source && <div className="text-[10.5px] text-ink-faint">via {e.source}</div>}
    </div>
  );
}
