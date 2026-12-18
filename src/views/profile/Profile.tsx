// The target dossier: everything the open case knows about one person (or one
// identifier), arranged for reading rather than for graph work. All of it is
// derived from the case on every change, so it fills in live while a run goes.

import { Fragment, memo, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, motion } from "motion/react";
import { MagnifyingGlass } from "@phosphor-icons/react";
import type { Confidence, Entity } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { CONFIDENCE_META, TYPE_META, isAlarm, useLeadTypes } from "../../lib/entity";
import { truncateMiddle } from "../../lib/format";
import { Button, Tabs, Tip } from "../../ui/controls";
import { TypeTile } from "../../ui/entity-bits";
import { buildDossier, placeName, type Dossier } from "./dossier";
import { CopyButton, CountUp, EmptyStage, usePicture, useWidth } from "./bits";
import { Orbit } from "./Orbit";
import { isIdentifier } from "./EntityRow";
import { OverviewPanel } from "./OverviewPanel";
import { AccountsPanel } from "./AccountsPanel";
import { ExposurePanel } from "./ExposurePanel";
import { IdentityPanel } from "./IdentityPanel";
import { PlacesPanel } from "./PlacesPanel";
import { WebPanel } from "./WebPanel";
import { RemoteImg } from "../../ui/RemoteImg";

export type ProfileTab = "overview" | "accounts" | "exposure" | "identity" | "places" | "web";

// remembered for the session so switching views and back lands where you were
let lastTab: ProfileTab = "overview";

export default function Profile() {
  const doc = useApp((s) => s.doc);
  const selectedId = useApp((s) => s.selectedId);
  const select = useApp((s) => s.select);
  const setView = useApp((s) => s.setView);
  // buildDossier asks canPivot which results are leads; that answer changes when /sources loads or a source is toggled
  const leadTypes = useLeadTypes();
  const d = useMemo(() => buildDossier(doc), [doc, leadTypes]);
  const [tab, setTabState] = useState<ProfileTab>(lastTab);
  const [ref, width] = useWidth<HTMLDivElement>();
  const scroller = useRef<HTMLDivElement>(null);
  const tabsAnchor = useRef<HTMLDivElement>(null);

  const setTab = (t: ProfileTab, reveal = false) => {
    lastTab = t;
    setTabState(t);
    const el = scroller.current;
    const anchor = tabsAnchor.current;
    if (!el || !anchor) return;
    const top = anchor.offsetTop;
    // Once the tab bar is stuck, a new tab should start at its own top rather than
    // somewhere in the middle at the old tab's scroll position.
    if (el.scrollTop > top + 1) el.scrollTop = top;
    else if (reveal && el.scrollTop < top - 4) el.scrollTo({ top, behavior: "smooth" });
  };

  if (!d.seed) {
    return (
      <EmptyStage
        types={["account", "person", "email"]}
        title="No one to profile yet"
        actions={
          <Button tone="primary" icon={MagnifyingGlass} onClick={() => setView("board")}>
            Start a search on the board
          </Button>
        }
      >
        Search a username, email, name or phone number and this page builds itself: accounts, exposure, places and the leads worth checking next.
      </EmptyStage>
    );
  }

  const identityCount = d.identity.reduce((n, g) => n + g.items.length, 0);
  const alarmCount = d.findings.filter((f) => f.finding.severity !== "info" && f.finding.severity !== "low").length;

  return (
    <div ref={scroller} className="absolute inset-0 overflow-y-auto overflow-x-hidden">
      <div ref={ref} className="relative min-h-full pb-16">
        <Hero d={d} width={width} selectedId={selectedId} onSelect={select} />
        <Counters d={d} onJump={(t) => setTab(t, true)} />

        {/* offsetTop of a stuck sticky element reports where it is stuck, so the
            resting position of the tab bar is measured from this marker instead */}
        <div ref={tabsAnchor} className="mt-7" aria-hidden="true" />
        <div className="sticky top-0 z-20 bg-slab">
          <div className="px-4">
            <Tabs
              layoutKey="profile"
              value={tab}
              onChange={(t) => setTab(t)}
              tabs={[
                { value: "overview", label: "Overview" },
                { value: "accounts", label: "Accounts", count: d.accounts.length },
                { value: "exposure", label: "Exposure", count: d.findings.length, alarm: alarmCount > 0 },
                { value: "identity", label: "Identity", count: identityCount },
                { value: "places", label: "Places", count: d.places.length },
                { value: "web", label: "Search the web" },
              ]}
            />
          </div>
        </div>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={tab}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6, transition: { duration: 0.12 } }}
            transition={{ type: "spring", stiffness: 420, damping: 36 }}
            className="px-8 pt-6"
          >
            {tab === "overview" && <OverviewPanel d={d} width={width} selectedId={selectedId} onSelect={select} onJump={(t) => setTab(t, true)} />}
            {tab === "accounts" && <AccountsPanel d={d} width={width} selectedId={selectedId} onSelect={select} />}
            {tab === "exposure" && <ExposurePanel d={d} doc={doc} selectedId={selectedId} onSelect={select} />}
            {tab === "identity" && <IdentityPanel d={d} selectedId={selectedId} onSelect={select} />}
            {tab === "places" && <PlacesPanel d={d} width={width} selectedId={selectedId} onSelect={select} />}
            {tab === "web" && <WebPanel d={d} />}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- header

const ORBIT_MIN_WIDTH = 720;
const HEADLINE_MAX = 72;

const Hero = memo(function Hero({ d, width, selectedId, onSelect }: { d: Dossier; width: number; selectedId: string | null; onSelect: (id: string) => void }) {
  const seed = d.seed!;
  const showOrbit = width >= ORBIT_MIN_WIDTH;
  const orbitSize = Math.round(Math.min(350, Math.max(300, width * 0.36)));
  const centre = d.nameEntity ?? seed;
  const ringIdentities = useMemo(() => d.identity.flatMap((g) => g.items).filter((e) => e.id !== centre.id && e.id !== seed.id), [d.identity, centre.id, seed.id]);
  const nameIsIdent = d.nameFrom === "seed" && isIdentifier(seed);
  // a pathological value (a pasted blob, a 900-character address) must not take over the page
  const headline = d.name.length > HEADLINE_MAX ? truncateMiddle(d.name, HEADLINE_MAX) : d.name;
  const nameSize = headline.length <= 13 ? "text-hero" : headline.length <= 22 ? "text-[42px] leading-[42px]" : "text-h1";

  return (
    <header className="relative flex items-stretch gap-4 pl-8 pr-4 pt-8">
      {/* a quiet field of dots under the orbit, so it stands on something */}
      {showOrbit && (
        <div
          className="dot-field pointer-events-none absolute right-0 top-0 h-full opacity-70"
          style={{
            width: orbitSize + 120,
            WebkitMaskImage: "radial-gradient(closest-side, #000 35%, transparent)",
            maskImage: "radial-gradient(closest-side, #000 35%, transparent)",
          }}
        />
      )}

      <div className="relative flex min-w-0 flex-1 flex-col pb-1">
        <div className="flex items-center gap-2.5">
          <TypeTile type={seed.type} size={24} state="seed" />
          <span className="flex-none whitespace-nowrap text-small text-ink-3">Searched {TYPE_META[seed.type].one.toLowerCase()}</span>
          <button
            onClick={() => onSelect(seed.id)}
            className={cn("selectable min-w-0 truncate rounded-[5px] text-small text-ink-2 transition-colors hover:text-ink", isIdentifier(seed) && "ident")}
          >
            {seed.value}
          </button>
          <CopyButton value={seed.value} what={seed.type === "email" ? "email" : seed.type === "username" ? "username" : "value"} size={22} />
        </div>

        {!showOrbit && d.avatars.length > 0 && <SmallAvatar sources={d.avatars} />}

        <motion.h1
          initial={{ opacity: 0, y: 12, filter: "blur(6px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          transition={{ type: "spring", stiffness: 200, damping: 26, delay: 0.05 }}
          className={cn("selectable mt-5 break-words text-ink", nameIsIdent ? "ident font-[500]" : cn("display", nameSize))}
          // .ident sizes itself relative to its parent, so an identifier headline needs an explicit size
          style={nameIsIdent ? { fontSize: headline.length <= 22 ? 32 : headline.length <= 34 ? 26 : 21, lineHeight: 1.18, letterSpacing: "-0.02em" } : undefined}
          title={headline !== d.name ? d.name : undefined}
        >
          {nameIsIdent ? breakable(headline) : headline}
        </motion.h1>
        <NameOrigin d={d} onSelect={onSelect} />

        <Facts d={d} onSelect={onSelect} />

        <div className="mt-7">
          <ConfidenceStrip d={d} selectedId={selectedId} onSelect={onSelect} />
        </div>
      </div>

      {showOrbit && (
        <div className="relative -mr-2 -mt-3 flex-none">
          <Orbit
            size={orbitSize}
            avatars={d.avatars}
            centre={centre}
            centreType={centre.type}
            accounts={d.accounts}
            identities={ringIdentities}
            selectedId={selectedId}
            onSelect={onSelect}
          />
        </div>
      )}
    </header>
  );
});

/** Lets a long identifier wrap after its separators instead of mid-word. */
function breakable(v: string): ReactNode {
  return v.split(/(?<=[@._\-/])/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));
}

function SmallAvatar({ sources }: { sources: string[] }) {
  const [src, fail] = usePicture(sources);
  if (!src) return null;
  return (
    <RemoteImg
      src={src}
      onError={fail}
      className="mt-5 h-16 w-16 rounded-card border object-cover shadow-bloom"
      style={{ borderColor: "var(--mint-line)" }}
    />
  );
}

function NameOrigin({ d, onSelect }: { d: Dossier; onSelect: (id: string) => void }) {
  const e = d.nameEntity;
  if (!e || d.nameFrom === "seed") {
    return <p className="mt-2 text-small text-ink-3">No real name found yet. The profile is built around what you searched.</p>;
  }
  return (
    <p className="mt-2 text-small text-ink-3">
      Name from{" "}
      <button onClick={() => onSelect(e.id)} className="text-ink-2 underline decoration-wire-hi underline-offset-[3px] transition-colors hover:text-ink">
        {e.source ?? "a linked result"}
      </button>
      {e.confidence && <span>, {CONFIDENCE_META[e.confidence].label.toLowerCase()}</span>}
    </p>
  );
}

function Facts({ d, onSelect }: { d: Dossier; onSelect: (id: string) => void }) {
  const facts: { label: string; e: Entity; text: string; ident?: boolean }[] = [];
  if (d.org) facts.push({ label: "Organisation", e: d.org, text: d.org.label });
  if (d.place) facts.push({ label: "Based in", e: d.place, text: placeName(d.place) });
  if (d.email && d.email.id !== d.seed?.id) facts.push({ label: "Email", e: d.email, text: d.email.value, ident: true });
  if (!facts.length) return null;
  return (
    <dl className="mt-6 flex flex-wrap gap-x-8 gap-y-3">
      {facts.map((f) => (
        <div key={f.label} className="min-w-0">
          <dt className="text-micro text-ink-3">{f.label}</dt>
          <dd className="m-0 mt-0.5">
            <button
              onClick={() => onSelect(f.e.id)}
              className={cn(
                "max-w-[260px] truncate text-left text-body text-ink transition-colors hover:text-mint",
                f.ident && "ident text-small",
                isAlarm(f.e) && "text-alarm"
              )}
            >
              {f.text}
            </button>
          </dd>
        </div>
      ))}
    </dl>
  );
}

// ---------------------------------------------------------------- confidence strip

const STRIP_ORDER: (Confidence | "none")[] = ["confirmed", "likely", "unverified", "none"];
const STRIP_LABEL: Record<Confidence | "none", string> = { confirmed: "confirmed", likely: "likely", unverified: "unverified", none: "unrated" };

function squareStyle(c: Confidence | "none", selected: boolean): CSSProperties {
  if (selected) return { background: "var(--mint)", borderColor: "var(--mint)", boxShadow: "0 0 0 2px var(--slab), 0 0 0 3px var(--mint-2)" };
  switch (c) {
    case "confirmed":
      return { background: "var(--mint)", borderColor: "var(--mint)" };
    case "likely":
      return { background: "var(--ink-3)", borderColor: "var(--ink-3)" };
    case "unverified":
      return { background: "transparent", borderColor: "var(--ink-3)", borderStyle: "dashed" };
    default:
      return { background: "transparent", borderColor: "var(--wire-hi)" };
  }
}

/**
 * One square per result, ordered by how sure we are. It is the shape of the case
 * at a glance: a long mint run means most of it is proven.
 */
const ConfidenceStrip = memo(function ConfidenceStrip({ d, selectedId, onSelect }: { d: Dossier; selectedId: string | null; onSelect: (id: string) => void }) {
  const total = d.strip.length;
  const MAX = 96;
  const list = total > MAX ? null : d.strip;
  return (
    <div>
      <div className="text-small text-ink-2">
        How sure the <span className="tabular-nums">{total}</span> results are
      </div>
      {list ? (
        <div className="mt-2.5 flex flex-wrap gap-[3px]" role="list" aria-label="Results by confidence">
          {list.map((e, i) => {
            const c = e.confidence ?? "none";
            return (
              <Tip key={e.id} label={`${e.label}, ${STRIP_LABEL[c]}`} side="top">
                <motion.button
                  role="listitem"
                  aria-label={`${e.label}, ${STRIP_LABEL[c]}`}
                  onClick={() => onSelect(e.id)}
                  initial={{ opacity: 0, scale: 0 }}
                  animate={{ opacity: 1, scale: 1 }}
                  transition={{ type: "spring", stiffness: 600, damping: 26, delay: 0.25 + i * 0.012 }}
                  whileHover={{ scale: 1.6 }}
                  className="block h-[9px] w-[9px] rounded-[2.5px] border"
                  style={squareStyle(c, e.id === selectedId)}
                />
              </Tip>
            );
          })}
        </div>
      ) : (
        <div className="mt-2.5 flex h-[9px] w-full gap-[3px]">
          {STRIP_ORDER.filter((c) => d.confidence[c]).map((c) => (
            <span key={c} className="block h-full rounded-[2.5px] border" style={{ ...squareStyle(c, false), flex: d.confidence[c] }} />
          ))}
        </div>
      )}
      <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-small">
        {STRIP_ORDER.filter((c) => d.confidence[c]).map((c) => (
          <span key={c} className="inline-flex items-center gap-1.5 text-ink-3">
            <span className="block h-[7px] w-[7px] rounded-[2px] border" style={squareStyle(c, false)} />
            <span className="tabular-nums text-ink-2">{d.confidence[c]}</span> {STRIP_LABEL[c]}
          </span>
        ))}
      </div>
    </div>
  );
});

// ---------------------------------------------------------------- counters

interface Counter {
  key: string;
  label: string;
  value: number;
  detail: string;
  /** what the joint beside the number says */
  joint: "lit" | "open" | "alarm";
  jointTip: string;
  tab: ProfileTab;
}

const Counters = memo(function Counters({ d, onJump }: { d: Dossier; onJump: (t: ProfileTab) => void }) {
  const confirmedAccounts = d.accounts.filter((a) => a.confidence === "confirmed").length;
  const platforms = new Set(d.accounts.map((a) => (a.props?.platform ?? a.label).toLowerCase())).size;
  const confirmedEmails = d.emails.filter((a) => a.confidence === "confirmed").length;
  const exact = d.places.filter((p) => p.geo?.precision === "exact").length;
  const serious = d.findings.filter((f) => f.finding.severity === "high" || f.finding.severity === "critical").length;

  const items: Counter[] = [
    {
      key: "accounts",
      label: "Accounts",
      value: d.accounts.length,
      detail: d.accounts.length ? `${confirmedAccounts} confirmed on ${platforms} ${platforms === 1 ? "site" : "sites"}` : "None found yet",
      joint: confirmedAccounts ? "lit" : "open",
      jointTip: confirmedAccounts ? "At least one account is confirmed" : "No account is confirmed yet",
      tab: "accounts",
    },
    {
      key: "emails",
      label: "Emails",
      value: d.emails.length,
      detail: d.emails.length ? `${confirmedEmails} confirmed` : "None found yet",
      joint: confirmedEmails ? "lit" : "open",
      jointTip: confirmedEmails ? "At least one email is confirmed" : "No email is confirmed yet",
      tab: "identity",
    },
    {
      key: "places",
      label: "Places",
      value: d.places.length,
      detail: d.places.length ? (exact ? `${exact} exact ${exact === 1 ? "position" : "positions"}` : "City level or wider") : "None found yet",
      joint: exact ? "alarm" : d.places.length ? "lit" : "open",
      jointTip: exact ? "An exact position is known, which is sensitive" : d.places.length ? "Places are known" : "No place is known yet",
      tab: "places",
    },
    {
      key: "findings",
      label: "Findings",
      value: d.findings.length,
      detail: d.findings.length ? (serious ? `${serious} rated high or worse` : "None rated high") : "Nothing flagged",
      joint: serious ? "alarm" : d.findings.length ? "lit" : "open",
      jointTip: serious ? "Something here is rated high or worse" : "No serious findings",
      tab: "exposure",
    },
  ];

  return (
    <div className="relative mx-8 mt-7 grid grid-cols-4 border-y border-wire">
      {items.map((c, i) => (
        <button
          key={c.key}
          onClick={() => onJump(c.tab)}
          className={cn(
            "group relative flex min-w-0 flex-col items-start px-4 pb-3.5 pt-3 text-left transition-colors duration-150 hover:bg-[rgba(255,255,255,.018)]",
            i > 0 && "border-l border-wire",
            i === 0 && "pl-0"
          )}
        >
          <span className="flex items-start gap-2">
            <CountUp value={c.value} className={cn("display text-[46px] leading-[44px]", c.value ? "text-ink" : "text-ink-4")} />
            <span title={c.jointTip} className="mt-[5px]">
              <span
                className={cn("joint transition-transform duration-200 group-hover:scale-125")}
                data-state={c.joint === "lit" ? "done" : c.joint === "alarm" ? "error" : undefined}
                style={
                  c.joint === "alarm"
                    ? { background: "var(--alarm)", borderColor: "var(--alarm)", boxShadow: "0 0 10px -1px rgba(255,107,98,.7)", width: 7, height: 7 }
                    : { width: 7, height: 7 }
                }
              />
            </span>
          </span>
          <span className="mt-2 text-body font-[560] text-ink-2 transition-colors group-hover:text-ink">{c.label}</span>
          <span className="truncate text-small text-ink-3">{c.detail}</span>
        </button>
      ))}
    </div>
  );
});
