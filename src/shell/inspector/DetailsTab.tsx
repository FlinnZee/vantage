import { memo, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowSquareOut, CaretDown, CopySimple, Eye, EyeSlash, GlobeHemisphereWest, LineSegment, PushPin, ShareNetwork, Target, Trash, X } from "@phosphor-icons/react";
import type { Entity, GeoPoint, SourceInfo } from "../../engine/types";
import { SEVERITY_RANK } from "../../engine/types";
import { useApp, useSelected, type RemovedSnapshot } from "../../store/app";
import { isManual, marksOf } from "../../store/merge";
import { cn } from "../../lib/cn";
import { CONFIDENCE_META, SEVERITY_LABEL, TYPE_META, isAlarm, useCanPivot } from "../../lib/entity";
import { isoDay, plural } from "../../lib/format";
import { pivotLinks, type PivotLink } from "../../lib/pivot";
import { chainOf } from "../../lib/detect";
import { IconButton } from "../../ui/controls";
import { ConfidenceBadge, Joint, SeverityPill, TypeTile, tileState } from "../../ui/entity-bits";
import { confirmAsk } from "../../ui/ask";
import { copyWithToast } from "../../report/clipboard";
import { CopyGlyph, Section, humanKey, identLabel, isUrl, looksLikeIdent, openLink } from "./bits";
import { CaseSummary } from "./CaseSummary";
import { TagEditor } from "./Marks";
import { PhotoDetails } from "./PhotoDetails";
import { RemoteImg } from "../../ui/RemoteImg";
import { hideOnBoard, pictureUrl, removeLink } from "../../views/board/actions";
import { startLinking } from "../../views/board/boardStore";
import { reverseByUrl } from "../../views/board/media/reverse";

export function DetailsTab() {
  const selected = useSelected();
  const photo = useApp((s) => (s.selectedPhoto ? s.doc.images[s.selectedPhoto] : undefined));
  if (selected) return <EntityDetails e={selected} />;
  if (photo) return <PhotoDetails img={photo} />;
  return <CaseSummary />;
}

// ------------------------------------------------------------------ entity

const EntityDetails = memo(function EntityDetails({ e }: { e: Entity }) {
  const findings = useMemo(() => [...(e.findings ?? [])].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]), [e.findings]);
  const props = useMemo(() => Object.entries(e.props ?? {}).filter(([, v]) => v != null && String(v).trim() !== ""), [e.props]);
  const times = useMemo(() => [...(e.times ?? [])].sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)), [e.times]);

  let i = 0;
  return (
    <div className="pb-6">
      <Header e={e} />
      {findings.length > 0 && (
        <Section title="Findings" count={findings.length} index={i++}>
          <div className="flex flex-col gap-1.5">
            {findings.map((f, k) => (
              <div
                key={`${f.label}|${f.value}|${k}`}
                className="grid grid-cols-[66px_minmax(0,1fr)] gap-2.5 rounded-tile border border-wire bg-plate px-2.5 py-2"
              >
                <span className="pt-px">
                  <SeverityPill value={f.severity} />
                </span>
                <span className="min-w-0">
                  <span className="block text-body text-ink">{f.label}</span>
                  <span className={cn("selectable block break-words text-small text-ink-2", looksLikeIdent(f.value) && "ident")}>{f.value}</span>
                  <span className="mt-0.5 block text-micro text-ink-3">From {f.source}</span>
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}
      {props.length > 0 && (
        <Section title="Properties" count={props.length} index={i++}>
          <dl className="grid grid-cols-[minmax(76px,auto)_minmax(0,1fr)] gap-x-3 gap-y-2">
            {props.map(([k, v]) => (
              <PropRow key={k} k={k} v={String(v)} />
            ))}
          </dl>
        </Section>
      )}
      {e.geo && (
        <Section title="Location" index={i++}>
          <LocationBlock geo={e.geo} fallbackLabel={e.label} />
        </Section>
      )}
      {times.length > 0 && (
        <Section title="Dates" count={times.length} index={i++}>
          <ol className="relative ml-[3px] border-l border-wire pl-4">
            {times.map((t, k) => (
              <li key={`${t.label}|${t.at}|${k}`} className="relative py-1.5">
                {/* flex, so the joint is not pushed down to the text baseline */}
                <span className="absolute -left-[20.5px] top-[10.5px] flex">
                  <Joint size={7} />
                </span>
                <span className="block text-small tabular-nums text-ink">{formatWhen(t.at)}</span>
                <span className="block text-small text-ink-3">{t.label}</span>
              </li>
            ))}
          </ol>
        </Section>
      )}
      <Connections e={e} index={i++} />
      <WebLinks e={e} index={i++} />
    </div>
  );
});

// ------------------------------------------------------------------ header + actions

function Header({ e }: { e: Entity }) {
  const pinned = useApp((s) => s.doc.pinned.includes(e.id));
  const target = useApp((s) => !!s.doc.targets?.includes(e.id));
  const hidden = useApp((s) => !!s.doc.hidden?.includes(e.id));
  const sameValue = e.label.trim().toLowerCase() === e.value.trim().toLowerCase();
  const state = e.seed ? "seed" : isAlarm(e) ? "alarm" : "idle";
  // "input" is how the engine marks the thing you typed; it is not a source worth listing
  const sources = [...new Set((e.sources?.length ? e.sources : e.source ? [e.source] : []).filter((s) => s !== "input"))];
  const method = typeof e.method === "string" && e.method ? e.method[0].toUpperCase() + e.method.slice(1) : null;
  // a long query-string URL or a pasted blob should not push the actions off screen
  const [full, setFull] = useState(false);
  const longValue = e.value.length > 160;
  const longLabel = !sameValue && e.label.length > 120;
  const clampValue = longValue && !full ? "line-clamp-4" : "block";

  return (
    <div className="relative px-4 pb-4 pt-4">
      {/* light from the tile: mint for the seed, red for an alarm, nothing for plain data */}
      {state !== "idle" && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 h-32"
          style={{
            background:
              state === "seed"
                ? "radial-gradient(200px 110px at 38px 30px, rgba(78,139,95,.28), transparent 70%)"
                : "radial-gradient(200px 110px at 38px 30px, rgba(255,107,98,.13), transparent 70%)",
          }}
        />
      )}
      <div className="relative flex items-start gap-3">
        <Avatar e={e} state={state} />
        <div className="min-w-0 flex-1">
          <div className="flex h-5 items-center gap-1.5 text-small text-ink-3">
            <span>{TYPE_META[e.type].one}</span>
            {e.seed && <Tag tone="mint">Seed</Tag>}
            {target && <Tag tone="mint">Target</Tag>}
            {pinned && <Tag>Pinned</Tag>}
            {!e.seed && e.depth != null && e.depth > 0 && <span className="text-ink-4">{plural(e.depth, "hop")} out</span>}
          </div>
          {sameValue ? (
            <div className="mt-0.5 flex items-start gap-1">
              <h2 className={cn("ident selectable min-w-0 flex-1 break-all pt-[3px] text-[15px] leading-[21px] text-ink", clampValue)}>{e.value}</h2>
              <CopyGlyph value={e.value} what={TYPE_META[e.type].one.toLowerCase()} />
            </div>
          ) : (
            <h2 className={cn("selectable display-soft mt-0.5 break-words text-h3 text-ink", longLabel && !full ? "line-clamp-3" : "block")}>{e.label}</h2>
          )}
        </div>
      </div>

      {!sameValue && (
        <div className="relative mt-3 flex items-center gap-1 rounded-tile border border-wire bg-ground py-1 pl-2.5 pr-1">
          <span className={cn("ident selectable min-w-0 flex-1 break-all py-0.5 text-small text-ink-2", clampValue)}>{e.value}</span>
          <CopyGlyph value={e.value} what="value" />
        </div>
      )}

      {(longValue || longLabel) && (
        <button type="button" onClick={() => setFull((f) => !f)} className="relative mt-1.5 text-micro text-ink-3 hover:text-ink-2">
          {full ? "Show less" : "Show all of it"}
        </button>
      )}

      {(e.confidence || method) && (
        <div className="relative mt-3 flex items-center gap-2" title={e.confidence ? CONFIDENCE_META[e.confidence].explain : undefined}>
          <ConfidenceBadge value={e.confidence} />
          {method && <span className="min-w-0 truncate text-small text-ink-2">{method}</span>}
        </div>
      )}

      {e.seed && !sources.length && (
        <p className="relative mt-2.5 text-small text-ink-3">You searched for this. Everything else in the case was found from here.</p>
      )}
      {sources.length > 0 && (
        <div className="relative mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="mr-0.5 text-small text-ink-3">Reported by</span>
          {sources.map((s) => (
            <span key={s} className="inline-flex h-[22px] items-center gap-1.5 rounded-[6px] border border-wire bg-plate px-1.5 text-micro text-ink-2">
              {/* one joint per source: a source is a point the result came in through */}
              <span className="h-[5px] w-[5px] rounded-[1.5px] bg-ink-3" />
              {s}
            </span>
          ))}
        </div>
      )}

      <TagEditor id={e.id} />

      {hidden && (
        <div className="relative mt-3 flex items-center gap-2 rounded-tile border border-wire bg-ground py-1.5 pl-2.5 pr-1.5 text-small text-ink-3">
          <EyeSlash size={13} className="flex-none" />
          <span className="min-w-0 flex-1">Hidden on the board</span>
          <button
            type="button"
            onClick={() => useApp.getState().showOnBoard([e.id])}
            className="flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-small text-ink-2 transition-colors hover:bg-plate-hi hover:text-ink"
          >
            <Eye size={12} />
            Show it
          </button>
        </div>
      )}

      <Actions e={e} pinned={pinned} target={target} hidden={hidden} />
    </div>
  );
}

function Avatar({ e, state }: { e: Entity; state: "seed" | "alarm" | "idle" }) {
  const [broken, setBroken] = useState(false);
  if (!e.avatar || broken) return <TypeTile type={e.type} size={44} state={state} />;
  return (
    <span className="relative flex-none">
      <RemoteImg
        src={e.avatar}
        onError={() => setBroken(true)}
        className={cn("h-11 w-11 rounded-[12px] border object-cover", state === "seed" ? "border-mint shadow-bloom" : "border-wire-hi")}
      />
      <span className="absolute -bottom-1 -right-1">
        <TypeTile type={e.type} size={20} state={state === "seed" ? "seed" : "idle"} className="!bg-plate-hi" />
      </span>
    </span>
  );
}

function Tag({ children, tone }: { children: string; tone?: "mint" }) {
  return (
    <span
      className={cn(
        "inline-flex h-[17px] items-center rounded-[5px] border px-1.5 text-micro font-[560]",
        tone === "mint" ? "border-[rgba(197,253,218,.35)] text-mint" : "border-wire-hi text-ink-2",
      )}
    >
      {children}
    </span>
  );
}

function snapshotOf(id: string): RemovedSnapshot {
  const d = useApp.getState().doc;
  return {
    caseId: d.id,
    entities: d.entities[id] ? [d.entities[id]] : [],
    edges: Object.values(d.edges).filter((ed) => ed.source === id || ed.target === id),
    positions: d.positions[id] ? { [id]: d.positions[id] } : {},
    pinned: d.pinned.filter((p) => p === id),
    seedId: d.seedId === id ? id : undefined,
    marks: marksOf(d, [id]),
  };
}

function asText(e: Entity): string {
  const lines = [`${e.label} (${TYPE_META[e.type].one})`];
  if (e.value !== e.label) lines.push(e.value);
  if (e.confidence) lines.push(`Confidence: ${CONFIDENCE_META[e.confidence].label}${e.method ? `, ${e.method}` : ""}`);
  const src = e.sources ?? (e.source ? [e.source] : []);
  if (src.length) lines.push(`Sources: ${src.join(", ")}`);
  for (const f of e.findings ?? []) lines.push(`${SEVERITY_LABEL[f.severity]}: ${f.label}, ${f.value}`);
  if (e.geo) lines.push(`Location: ${e.geo.label ? `${e.geo.label}, ` : ""}${e.geo.lat.toFixed(5)}, ${e.geo.lon.toFixed(5)}`);
  if (e.url) lines.push(e.url);
  return lines.join("\n");
}

function Actions({ e, pinned, target, hidden }: { e: Entity; pinned: boolean; target: boolean; hidden: boolean }) {
  // only a plain web address gets the button; anything else would just be refused on click
  const page = [e.url, e.value].find((u): u is string => typeof u === "string" && isUrl(u));
  const status = useApp((s) => s.backend.status);
  const allSources = useApp((s) => s.backend.sources);
  const expanding = useApp((s) => Object.values(s.runs).some((r) => r.status === "running" && r.entityId === e.id && r.caseId === s.doc.id));
  const [picker, setPicker] = useState(false);
  const canPivot = useCanPivot();
  const pivot = canPivot(e);
  const online = status === "online";
  // a chain's own sources only for an address of that chain, as the engine decides it
  const chain = e.type === "crypto" ? chainOf(e.value) : null;
  const usable = useMemo(
    () => allSources.filter((s) => s.enabled && s.accepts.includes(e.type) && (!s.chains?.length || (chain !== null && s.chains.includes(chain)))),
    [allSources, e.type, chain],
  );

  const reason = !pivot
    ? `${TYPE_META[e.type].many} cannot be sent back through the sources. The links under Search the web are the next step.`
    : status === "booting"
      ? "The lookup engine is still starting. Expand will be ready in a moment."
      : !online
        ? "The lookup engine is not answering, so Expand is paused. Vantage keeps retrying in the background."
        : null;

  const remove = async () => {
    const ok = await confirmAsk({
      title: `Remove ${e.label} from this case?`,
      body: "Its links go with it. You can undo this from the message that follows.",
      confirmLabel: "Remove",
      danger: true,
    });
    if (!ok) return;
    const snap = snapshotOf(e.id);
    const s = useApp.getState();
    s.removeEntities([e.id]);
    s.toast(`Removed ${e.label}`, "neutral", { label: "Undo", run: () => useApp.getState().restoreEntities(snap) });
  };

  return (
    <div className="relative mt-4">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          disabled={!pivot || !online || expanding}
          onClick={() => useApp.getState().expand(e.id)}
          className={cn(
            "group inline-flex h-8 flex-1 items-center justify-center gap-2 rounded-chip px-3 text-body font-[620] transition-[background,transform,box-shadow] duration-150 active:scale-[0.97]",
            expanding
              ? "border border-mint-3 bg-[rgba(197,253,218,.08)] text-mint"
              : "bg-mint text-mint-ink shadow-[0_0_0_1px_rgba(197,253,218,.6),0_8px_24px_-10px_rgba(78,139,95,.9)] hover:bg-[#d6ffe6] disabled:bg-plate-hi disabled:text-ink-3 disabled:shadow-none",
          )}
        >
          {expanding ? <Joint state="running" size={7} /> : <ShareNetwork size={15} weight="bold" />}
          {expanding ? "Expanding" : "Expand"}
          {!expanding && pivot && online && (
            <span className="rounded-[4px] border border-[rgba(8,23,14,.22)] px-1 text-[10.5px] font-[600] leading-[15px] text-[rgba(8,23,14,.7)]">E</span>
          )}
        </button>
        <div className="flex items-center gap-0.5 rounded-tile border border-wire bg-plate p-[3px]">
          <IconButton
            icon={ArrowSquareOut}
            label={page ? "Open the page in your browser" : "No page to open"}
            size={26}
            disabled={!page}
            className="disabled:opacity-35"
            onClick={() => page && void openLink(page)}
          />
          <IconButton icon={CopySimple} label="Copy as text" size={26} onClick={() => void copyWithToast(asText(e), "the details")} />
          <IconButton
            icon={PushPin}
            label={pinned ? "Unpin" : "Pin, so layout passes leave it where it is"}
            active={pinned}
            size={26}
            onClick={() => useApp.getState().togglePin(e.id)}
          />
          <IconButton
            icon={Target}
            label={target ? "No longer a target" : "Mark as target"}
            active={target}
            size={26}
            onClick={() => useApp.getState().setTarget([e.id], !target)}
          />
          <IconButton
            icon={hidden ? Eye : EyeSlash}
            label={hidden ? "Show on the board" : "Hide on the board"}
            size={26}
            onClick={() => (hidden ? useApp.getState().showOnBoard([e.id]) : hideOnBoard([e.id]))}
          />
          <IconButton icon={Trash} label="Remove from case" size={26} className="hover:!text-alarm" onClick={() => void remove()} />
        </div>
      </div>
      {reason && <p className="mt-2 text-small leading-[17px] text-ink-3">{reason}</p>}
      {pivot && online && usable.length > 1 && <SourcePicker e={e} sources={usable} open={picker} onToggle={() => setPicker((v) => !v)} disabled={expanding} />}
    </div>
  );
}

function SourcePicker({ e, sources, open, onToggle, disabled }: { e: Entity; sources: SourceInfo[]; open: boolean; onToggle: () => void; disabled: boolean }) {
  return (
    <div className="mt-2">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex h-6 items-center gap-1.5 rounded-[6px] px-1 text-small text-ink-3 transition-colors hover:text-ink-2"
      >
        <motion.span animate={{ rotate: open ? 0 : -90 }} transition={{ type: "spring", stiffness: 500, damping: 30 }} className="inline-flex">
          <CaretDown size={11} weight="bold" />
        </motion.span>
        Expand with one source
        <span className="tabular-nums text-ink-4">{sources.length}</span>
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.ul
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 420, damping: 38 }}
            className="overflow-hidden"
          >
            <div className="mt-1 rounded-tile border border-wire bg-plate p-1">
              {sources.map((src) => (
                <li key={src.id}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => useApp.getState().expand(e.id, [src.id])}
                    title={src.description}
                    className="flex w-full items-center gap-2.5 rounded-[8px] px-2 py-1.5 text-left text-small text-ink-2 transition-colors hover:bg-plate-top hover:text-ink disabled:opacity-40"
                  >
                    <Joint size={6} />
                    <span className="min-w-0 flex-1 truncate">{src.name}</span>
                    {!src.network && <span className="text-micro text-ink-3">On this machine</span>}
                  </button>
                </li>
              ))}
            </div>
          </motion.ul>
        )}
      </AnimatePresence>
    </div>
  );
}

// ------------------------------------------------------------------ sections

function PropRow({ k, v }: { k: string; v: string }) {
  const [open, setOpen] = useState(false);
  const url = isUrl(v);
  const ident = looksLikeIdent(v);
  const long = v.length > 140;
  return (
    <>
      <dt className="pt-px text-small text-ink-3">{humanKey(k)}</dt>
      <dd className="min-w-0 text-small text-ink">
        {url ? (
          <button
            type="button"
            onClick={() => void openLink(v)}
            className="ident group inline text-left text-mint-2 underline decoration-[rgba(143,227,176,.35)] underline-offset-2 [overflow-wrap:anywhere] hover:text-mint hover:decoration-mint"
            title="Open in your browser"
          >
            {v}
          </button>
        ) : (
          <span className={cn("selectable [overflow-wrap:anywhere]", ident && "ident", long && !open ? "line-clamp-4" : "block")}>{v}</span>
        )}
        {long && !url && (
          <button type="button" onClick={() => setOpen((o) => !o)} className="mt-0.5 text-micro text-ink-3 hover:text-ink-2">
            {open ? "Show less" : "Show all"}
          </button>
        )}
      </dd>
    </>
  );
}

const PRECISION: Record<NonNullable<GeoPoint["precision"]>, string> = {
  exact: "Exact position",
  city: "Accurate to the city",
  region: "Accurate to the region",
  country: "Country only",
};

function LocationBlock({ geo, fallbackLabel }: { geo: GeoPoint; fallbackLabel: string }) {
  const setView = useApp((s) => s.setView);
  const view = useApp((s) => s.view);
  const coords = `${geo.lat.toFixed(5)}, ${geo.lon.toFixed(5)}`;
  return (
    <div className="overflow-hidden rounded-tile border border-wire bg-plate">
      <div className="flex items-start gap-3 p-3">
        <MiniLocator lat={geo.lat} lon={geo.lon} />
        <div className="min-w-0 flex-1">
          <div className="text-body text-ink">{geo.label ?? fallbackLabel}</div>
          <div className="mt-0.5 flex items-center gap-1">
            <span className="ident selectable text-small text-ink-2">{coords}</span>
            <CopyGlyph value={coords} what="coordinates" size={22} />
          </div>
          {geo.precision && <div className="text-micro text-ink-3">{PRECISION[geo.precision]}</div>}
        </div>
      </div>
      <button
        type="button"
        disabled={view === "globe"}
        onClick={() => setView("globe")}
        className="flex h-8 w-full items-center justify-center gap-2 border-t border-wire text-small text-ink-2 transition-colors hover:bg-plate-hi hover:text-ink disabled:text-ink-4"
      >
        <GlobeHemisphereWest size={14} />
        {view === "globe" ? "Showing on the globe" : "Show on globe"}
      </button>
    </div>
  );
}

/** A tiny graticule disc with the point lit, so a coordinate reads as a place before it is read as numbers. */
const MiniLocator = memo(function MiniLocator({ lat, lon }: { lat: number; lon: number }) {
  const R = 25;
  const { paths, px, py } = useMemo(() => {
    // orthographic, centred a little west and south of the point so the curve of the disc shows
    const lam0 = ((lon - 25) * Math.PI) / 180;
    const phi0 = ((Math.max(-60, Math.min(60, lat)) - 10) * Math.PI) / 180;
    const project = (la: number, lo: number): [number, number, boolean] => {
      const phi = (la * Math.PI) / 180;
      const lam = (lo * Math.PI) / 180 - lam0;
      const cosc = Math.sin(phi0) * Math.sin(phi) + Math.cos(phi0) * Math.cos(phi) * Math.cos(lam);
      const x = R * Math.cos(phi) * Math.sin(lam);
      const y = R * (Math.cos(phi0) * Math.sin(phi) - Math.sin(phi0) * Math.cos(phi) * Math.cos(lam));
      return [R + x, R - y, cosc >= 0];
    };
    const trace = (pts: [number, number, boolean][]) => {
      let d = "";
      let pen = false;
      for (const [x, y, vis] of pts) {
        if (!vis) {
          pen = false;
          continue;
        }
        d += `${pen ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
        pen = true;
      }
      return d;
    };
    const paths: string[] = [];
    for (let lo = -180; lo < 180; lo += 30) {
      const pts: [number, number, boolean][] = [];
      for (let la = -90; la <= 90; la += 5) pts.push(project(la, lo));
      paths.push(trace(pts));
    }
    for (let la = -60; la <= 60; la += 30) {
      const pts: [number, number, boolean][] = [];
      for (let lo = -180; lo <= 180; lo += 5) pts.push(project(la, lo));
      paths.push(trace(pts));
    }
    const [px, py] = project(lat, lon);
    return { paths: paths.filter(Boolean), px, py };
  }, [lat, lon]);

  return (
    <svg width={R * 2} height={R * 2} viewBox={`0 0 ${R * 2} ${R * 2}`} className="flex-none" aria-hidden>
      <circle cx={R} cy={R} r={R - 0.5} fill="var(--ground)" stroke="var(--ink-4)" />
      {paths.map((d, k) => (
        <path key={k} d={d} fill="none" stroke="var(--ink-4)" strokeOpacity={0.7} strokeWidth={0.55} />
      ))}
      <circle cx={px} cy={py} r={6} fill="rgba(78,139,95,.35)" />
      <rect x={px - 2.5} y={py - 2.5} width={5} height={5} rx={1.2} fill="var(--mint)" />
    </svg>
  );
});

interface Link {
  other: Entity;
  label?: string;
  edgeId: string;
}

function Connections({ e, index }: { e: Entity; index: number }) {
  const edges = useApp((s) => s.doc.edges);
  const entities = useApp((s) => s.doc.entities);
  const select = useApp((s) => s.select);
  const [all, setAll] = useState(false);

  const view = useApp((s) => s.view);
  const { from, to, hand } = useMemo(() => {
    const from: Link[] = [];
    const to: Link[] = [];
    const hand: Link[] = [];
    for (const ed of Object.values(edges)) {
      const other = ed.target === e.id ? entities[ed.source] : ed.source === e.id ? entities[ed.target] : undefined;
      if (!other) continue;
      const row = { other, label: ed.label, edgeId: ed.id };
      // a link drawn by hand has no direction worth reading; it gets its own list
      if (isManual(ed)) hand.push(row);
      else if (ed.target === e.id) from.push(row);
      else to.push(row);
    }
    return { from, to, hand };
  }, [edges, entities, e.id]);

  const total = from.length + to.length + hand.length;
  const LIMIT = 10;
  // a hub can be found from dozens of places; keep a few of its leads in view either way
  const fromShown = all ? from : from.slice(0, LIMIT);
  const toShown = all ? to : to.slice(0, Math.max(3, LIMIT - fromShown.length));
  const hidden = from.length - fromShown.length + to.length - toShown.length;

  const row = ({ other, label, edgeId }: Link, manual = false) => (
    <li key={`${other.id}|${edgeId}`} className="group/row relative">
      <button
        type="button"
        onClick={() => select(other.id)}
        className="group flex w-full items-center gap-2.5 rounded-tile px-1.5 py-1 text-left transition-colors hover:bg-plate-hi"
      >
        <TypeTile type={other.type} size={24} state={tileState(other, false)} />
        <span className={cn("min-w-0 flex-1 truncate text-body text-ink-2 group-hover:text-ink", identLabel(other) && "ident text-small")}>{other.label}</span>
        {label && <span className={cn("max-w-[96px] flex-none truncate text-micro text-ink-3", manual && "group-hover/row:mr-6")}>{label}</span>}
      </button>
      {manual && (
        <button
          type="button"
          aria-label={`Remove the link to ${other.label}`}
          title="Remove this link"
          onClick={() => removeLink(edgeId)}
          className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-[6px] text-ink-3 opacity-0 transition-opacity hover:bg-plate-top hover:text-alarm focus-visible:opacity-100 group-hover/row:opacity-100"
        >
          <X size={12} />
        </button>
      )}
    </li>
  );

  const drawLink = () => {
    if (view !== "board") useApp.getState().setView("board");
    startLinking(e.id);
  };

  return (
    <Section
      title="Connections"
      count={total || undefined}
      index={index}
      aside={
        <button type="button" onClick={drawLink} className="flex h-6 items-center gap-1 rounded-[6px] px-1.5 text-micro text-ink-3 transition-colors hover:bg-plate-hi hover:text-ink-2">
          <LineSegment size={12} />
          Link to another card
        </button>
      }
    >
      {!total && <p className="px-1.5 text-small text-ink-3">Nothing links here yet. Draw a link to tie it to another result.</p>}
      {hand.length > 0 && (
        <>
          <div className="mb-1 px-1.5 text-micro text-ink-3">Linked by hand</div>
          <ul className="mb-2">{hand.map((l) => row(l, true))}</ul>
        </>
      )}
      {fromShown.length > 0 && (
        <>
          <div className="mb-1 px-1.5 text-micro text-ink-3">Found from</div>
          <ul className="mb-2">{fromShown.map((l) => row(l))}</ul>
        </>
      )}
      {toShown.length > 0 && (
        <>
          <div className="mb-1 px-1.5 text-micro text-ink-3">Leads to</div>
          <ul>{toShown.map((l) => row(l))}</ul>
        </>
      )}
      {hidden > 0 && (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="mt-1 h-7 w-full rounded-tile text-small text-ink-3 transition-colors hover:bg-plate-hi hover:text-ink-2"
        >
          Show {hidden} more
        </button>
      )}
    </Section>
  );
}

/** Extra lookups the shared pivot list leaves out, added here so the inspector covers each type well. */
function extraLinks(e: Entity): PivotLink[] {
  const v = encodeURIComponent(e.value.trim());
  switch (e.type) {
    case "email":
      return [{ label: "Have I Been Pwned", url: `https://haveibeenpwned.com/account/${v}` }];
    case "username":
      return [{ label: "GitHub search", url: `https://github.com/search?q=${v.replace(/^%40/, "")}&type=users` }];
    case "domain":
      return [{ label: "SecurityTrails", url: `https://securitytrails.com/domain/${v}/dns` }];
    default:
      return [];
  }
}

function WebLinks({ e, index }: { e: Entity; index: number }) {
  const links = useMemo(() => {
    const seen = new Set<string>();
    const out: PivotLink[] = [];
    const picture = pictureUrl(e);
    const reverse = picture ? reverseByUrl(picture).map((l) => ({ ...l, label: `${l.label}, this picture` })) : [];
    for (const l of [...pivotLinks(e), ...extraLinks(e), ...reverse]) {
      if (seen.has(l.url) || seen.has(l.label)) continue;
      seen.add(l.url);
      seen.add(l.label);
      out.push(l);
    }
    return out;
  }, [e]);
  if (!links.length) return null;
  return (
    <Section title="Search the web" count={links.length} index={index}>
      <div className="flex flex-wrap gap-1.5">
        {links.map((l) => (
          <button
            key={l.url}
            type="button"
            onClick={() => void openLink(l.url)}
            title={l.url}
            className="inline-flex h-7 items-center gap-1.5 rounded-chip border border-wire bg-plate px-2 text-small text-ink-2 transition-[background,border-color,color] duration-150 hover:border-wire-hi hover:bg-plate-hi hover:text-ink active:scale-[0.97]"
          >
            <ArrowSquareOut size={12} className="text-ink-3" />
            {l.label}
          </button>
        ))}
      </div>
      <p className="mt-2.5 text-micro leading-[15px] text-ink-3">These open in your own browser, which does not use the proxy set in Settings.</p>
    </Section>
  );
}

function formatWhen(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  const hasTime = /T\d{2}:\d{2}/.test(at);
  return hasTime ? `${isoDay(at)}, ${d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}` : isoDay(at);
}
