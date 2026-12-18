import { memo, useState, type CSSProperties } from "react";
import { Handle, Position, useViewportStore, type NodeProps } from "@xyflow/react";
import { PushPin, Target } from "@phosphor-icons/react";
import type { Entity, EntityType, Severity, SourceState } from "../../engine/types";
import { TYPE_META, isAlarm, topSeverity } from "../../lib/entity";
import { cn } from "../../lib/cn";
import { truncateMiddle } from "../../lib/format";
import { useApp } from "../../store/app";
import { ConfidenceBadge, Joint, TypeTile, tileState } from "../../ui/entity-bits";
import { takeFreshNode, useBoardUI } from "./boardStore";
import { LOD_ZOOM, type EntityNodeT } from "./types";
import { RemoteImg } from "../../ui/RemoteImg";

type Tone = "seed" | "alarm" | "plain";
type Size = "hero" | "large" | "compact" | "normal";

const WIDTH: Record<Size, number> = { hero: 256, large: 240, compact: 204, normal: 226 };
const TILE_FAR: Record<Size, number> = { hero: 60, large: 52, compact: 40, normal: 46 };
// zoomed out, labels are drawn large in board units; long identifiers are cut in the middle so neighbours stay readable
const FAR_LABEL_MAX = 24;
// the card header shares its row with the confidence badge, so the longest type names get a shorter form
const CARD_TYPE: Partial<Record<EntityType, string>> = { service: "Service", crypto: "Crypto", asn: "AS number", pgp_key: "Public key" };
const CARD_TAGS = 3;

function sizeOf(e: Entity): Size {
  if (e.seed) return "hero";
  if (e.type === "person") return "large";
  if (e.type === "account") return "compact";
  return "normal";
}

/** The tile size and label a node shows when zoomed out, for the label layout on the board. */
export function farTileSize(e: Entity): number {
  return TILE_FAR[sizeOf(e)];
}
export function farLabelText(e: Entity): string {
  return truncateMiddle(e.label, FAR_LABEL_MAX);
}

function toneOf(e: Entity): Tone {
  if (e.seed) return "seed";
  if (isAlarm(e) || e.type === "breach") return "alarm";
  return "plain";
}

function EntityNodeView({ id, data, selected, dragging }: NodeProps<EntityNodeT>) {
  const e = data.entity;
  const far = useViewportStore((s) => s.transform[2] < LOD_ZOOM);
  const dim = useBoardUI((s) => s.focus != null && !s.focus.has(id));
  const runSig = useBoardUI((s) => s.runs[id] ?? "");
  const tilt = useBoardUI((s) => (s.drag?.id === id ? s.drag.tilt : 0));
  const place = useBoardUI((s) => s.labels.get(id));
  const [fresh] = useState(() => takeFreshNode(id));

  const size = sizeOf(e);
  const tone = toneOf(e);
  const running = runSig.includes("running") || runSig.includes("queued");
  const radius = far ? Math.max(8, TILE_FAR[size] * 0.27) : 13;
  const style = {
    "--tilt": `${dragging ? tilt : 0}deg`,
    "--r": `${radius}px`,
    "--w": `${WIDTH[size]}px`,
    "--t": `${TILE_FAR[size]}px`,
    // findings tint the node with the colour of their worst severity
    ...(tone === "alarm" ? { "--tint": `var(--sev-${topSeverity(e) ?? "high"})` } : {}),
  } as CSSProperties;

  return (
    <div className={cn("vn", fresh && "vn-pop")} data-dim={dim || undefined} data-target={data.target || undefined} style={style}>
      <Handle type="target" position={Position.Top} className="vn-handle" isConnectable={false} />
      <Handle type="source" position={Position.Bottom} className="vn-handle" isConnectable={false} />
      {far ? (
        <FarTile e={e} size={size} tone={tone} selected={selected} running={running} place={place} />
      ) : (
        <Card e={e} size={size} tone={tone} pinned={data.pinned} running={running} target={data.target} tags={data.tags} />
      )}
      {data.lead && !running && <Lead id={id} label={e.label} far={far} />}
      {runSig && <RunJoints sig={runSig} above={far} />}
    </div>
  );
}

export const EntityNode = memo(EntityNodeView);

/** The seed card exactly as the board will draw it, for the search hub's hand-off. */
export function SeedPreview({ entity, running }: { entity: Entity; running?: boolean }) {
  return (
    <div className="vn" style={{ "--w": `${WIDTH.hero}px`, "--r": "13px" } as CSSProperties}>
      <Card e={entity} size="hero" tone="seed" pinned={false} running={!!running} target={false} tags={[]} />
    </div>
  );
}

function FarTile({ e, size, tone, selected, running, place }: { e: Entity; size: Size; tone: Tone; selected: boolean; running: boolean; place?: string }) {
  const px = TILE_FAR[size];
  return (
    <div className="vn-body vn-far" data-tone={tone === "plain" ? undefined : tone}>
      <div className={cn("vn-far-tile", running && "vn-running")}>
        <Face e={e} size={px} ring={tone === "seed" ? "seed" : selected ? "selected" : "plain"} state={tileState(e, false)} />
      </div>
      <div className="vn-far-label" data-tone={tone === "plain" ? undefined : tone} data-place={place} title={e.label}>
        {farLabelText(e)}
      </div>
    </div>
  );
}

function Card({
  e,
  size,
  tone,
  pinned,
  running,
  target,
  tags,
}: {
  e: Entity;
  size: Size;
  tone: Tone;
  pinned: boolean;
  running: boolean;
  target: boolean;
  tags: readonly string[];
}) {
  const meta = TYPE_META[e.type];
  const sev = topSeverity(e);
  const findings = e.findings?.length ?? 0;
  // what the person typed is not a source that reported anything
  const sources = (e.sources ?? (e.source ? [e.source] : [])).filter((x) => x !== "input").length;
  const showValue = e.value !== e.label && !/^https?:\/\//i.test(e.value);
  const sub = e.type === "account" ? (e.props?.category ?? e.props?.platform) : e.type === "person" ? (e.props?.company ?? e.props?.location) : undefined;
  const compact = size === "compact";
  const tile = compact ? 30 : size === "hero" ? 42 : size === "large" ? 40 : 34;
  // accounts stay compact unless there is something to flag
  const footer = findings > 0 || pinned || (!compact && sources > 0);

  return (
    <div
      className={cn("vn-body vn-card", running && "vn-running")}
      data-tone={tone === "plain" ? undefined : tone}
    >
      <div className={cn("flex items-center gap-2.5", compact ? "px-2.5 py-2" : "px-3 pb-2.5 pt-3")}>
        <Face e={e} size={tile} ring={tone === "seed" ? "seed" : "plain"} state={tone === "seed" ? "seed" : tone === "alarm" ? "alarm" : "idle"} />
        <div className="min-w-0 flex-1">
          {!compact && (
            <div className="mb-0.5 flex items-center gap-1.5">
              {target && (
                <span title="Marked as target" className="flex flex-none">
                  <Target size={12} weight="bold" className="text-mint" aria-label="Marked as target" />
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-micro text-ink-3">
                {e.seed ? `${meta.one} you searched` : (CARD_TYPE[e.type] ?? meta.one)}
              </span>
              {!e.seed && <ConfidenceBadge value={e.confidence} compact />}
            </div>
          )}
          <div
            className={cn("truncate text-ink", size === "hero" ? "display-soft text-[16px] leading-[21px]" : size === "large" ? "text-lead font-[600]" : "text-body font-[560]")}
            title={e.label}
          >
            {e.label}
          </div>
          {compact && (
            <div className="mt-0.5 flex items-center gap-2">
              {target && <Target size={12} weight="bold" className="flex-none text-mint" aria-label="Marked as target" />}
              {sub && <span className="min-w-0 truncate text-micro text-ink-3">{sub}</span>}
              <ConfidenceBadge value={e.confidence} compact />
            </div>
          )}
          {!compact && showValue && <div className="ident mt-0.5 truncate text-[10.5px] leading-[15px] text-ink-3">{truncateMiddle(e.value, 30)}</div>}
          {!compact && !showValue && sub && <div className="mt-0.5 truncate text-small text-ink-3">{sub}</div>}
        </div>
      </div>
      {tags.length > 0 && (
        <div className={cn("flex flex-wrap items-center gap-1", compact ? "px-2.5 pb-2" : "px-3 pb-2.5")}>
          {tags.slice(0, CARD_TAGS).map((t) => (
            <span key={t} className="max-w-[96px] truncate rounded-[5px] border border-wire-hi bg-plate-hi px-1.5 text-[10.5px] leading-[16px] text-ink-2" title={t}>
              {t}
            </span>
          ))}
          {tags.length > CARD_TAGS && <span className="text-[10.5px] leading-[16px] text-ink-3">+{tags.length - CARD_TAGS}</span>}
        </div>
      )}
      {footer && (
        <div className={cn("vn-foot flex h-[27px] items-center gap-3 border-t px-3 text-micro", tone === "seed" ? "border-[rgba(197,253,218,.12)]" : "border-wire")}>
          {sources > 0 && (
            <span className="flex items-center gap-1.5 text-ink-3" title={e.sources?.join(", ") ?? e.source}>
              <span className="flex gap-[2px]">
                {Array.from({ length: Math.min(sources, 4) }, (_, i) => (
                  <span key={i} className="h-[5px] w-[5px] rounded-[1.5px] bg-ink-4" />
                ))}
              </span>
              {sources === 1 ? "1 source" : `${sources} sources`}
            </span>
          )}
          {findings > 0 && sev && <FindingCount n={findings} sev={sev} />}
          <span className="flex-1" />
          {pinned && <PushPin size={12} weight="fill" className="text-ink-2" aria-label="Pinned" />}
        </div>
      )}
    </div>
  );
}

function FindingCount({ n, sev }: { n: number; sev: Severity }) {
  return (
    <span className="flex items-center gap-1.5 font-[600]" style={{ color: `var(--sev-${sev})` }}>
      <span className="h-[6px] w-[6px] rounded-[2px]" style={{ background: `var(--sev-${sev})`, boxShadow: `0 0 8px -1px var(--sev-${sev})` }} />
      {n === 1 ? "1 finding" : `${n} findings`}
    </span>
  );
}

type Ring = "seed" | "selected" | "plain";

/** The picture a person or the searched card carries, or the type icon when there is none or it will not load. */
function Face({ e, size, ring, state }: { e: Entity; size: number; ring: Ring; state: ReturnType<typeof tileState> }) {
  // remembered per address, so a new picture for the same card gets its own try
  const [broken, setBroken] = useState<string | null>(null);
  if (e.avatar && (e.type === "person" || e.seed) && broken !== e.avatar) {
    const src = e.avatar;
    return <Avatar src={src} size={size} ring={ring} onBroken={() => setBroken(src)} />;
  }
  return <TypeTile type={e.type} size={size} state={state} className="vn-tile" />;
}

function Avatar({ src, size, ring, onBroken }: { src: string; size: number; ring: Ring; onBroken: () => void }) {
  return (
    <span
      className={cn(
        "relative block flex-none overflow-hidden border bg-plate-hi",
        ring === "seed" ? "border-mint shadow-bloom" : ring === "selected" ? "border-mint-2" : "border-wire-hi"
      )}
      style={{ width: size, height: size, borderRadius: Math.max(7, size * 0.27) }}
    >
      <RemoteImg src={src} className="h-full w-full object-cover" onError={onBroken} />
    </span>
  );
}

function Lead({ id, label, far }: { id: string; label: string; far: boolean }) {
  return (
    <button
      type="button"
      className="vn-lead nodrag nopan"
      data-far={far || undefined}
      aria-label={`Follow ${label}`}
      onClick={(ev) => {
        ev.stopPropagation();
        useApp.getState().expand(id);
      }}
      onDoubleClick={(ev) => ev.stopPropagation()}
    >
      <span className="vn-lead-tip rounded-chip px-2 py-1 text-small text-ink floating">Follow this lead</span>
    </button>
  );
}

const MAX_JOINTS = 14;

/** One joint per source asked about this entity: hollow while waiting, mint once it answered. */
function RunJoints({ sig, above }: { sig: string; above: boolean }) {
  const states = sig.split(",") as SourceState[];
  const shown = states.slice(0, MAX_JOINTS);
  return (
    <div className={cn("vn-joints", above && "vn-joints-above")} aria-hidden>
      {shown.map((s, i) => (
        <Joint key={i} state={s} size={6} />
      ))}
      {states.length > MAX_JOINTS && <span className="text-[10px] leading-[6px] text-ink-3">+{states.length - MAX_JOINTS}</span>}
    </div>
  );
}
