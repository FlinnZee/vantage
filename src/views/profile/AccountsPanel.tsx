import { memo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { motion, useMotionTemplate, useMotionValue, useReducedMotion, useSpring } from "motion/react";
import { ArrowSquareOut } from "@phosphor-icons/react";
import type { Entity } from "../../engine/types";
import { useApp } from "../../store/app";
import { cn } from "../../lib/cn";
import { isAlarm, topSeverity } from "../../lib/entity";
import { LINK_NOT_OPENED, openExternal } from "../../lib/pivot";
import { Button } from "../../ui/controls";
import { ConfidenceBadge, SeverityPill } from "../../ui/entity-bits";
import { accountHandle, accountUrl, parseDate, platformOf, type Dossier } from "./dossier";
import { platformGlyph } from "./platforms";

const MIN_CARD = 214;
const GAP = 12;
const GUTTER = 156;

export const AccountsPanel = memo(function AccountsPanel({
  d,
  width,
  selectedId,
  onSelect,
}: {
  d: Dossier;
  width: number;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const gutter = width >= 700;
  const inner = Math.max(0, width - 64 - (gutter ? GUTTER : 0));
  const cols = Math.max(1, Math.floor((inner + GAP) / (MIN_CARD + GAP)));
  const seedHandle = d.seed?.type === "username" ? d.seed.value.replace(/^@/, "") : undefined;

  if (!d.accounts.length) {
    return <Quiet>No accounts yet. Search a username, or expand a name or email on the board, and the sites that know this handle show up here.</Quiet>;
  }

  const confirmed = d.accounts.filter((a) => a.confidence === "confirmed").length;
  const likely = d.accounts.filter((a) => a.confidence === "likely").length;
  const unverified = d.accounts.length - confirmed - likely;
  let index = 0;

  return (
    <div>
      <p className="mb-7 max-w-[68ch] text-body text-ink-2">
        <span className="text-ink">
          {confirmed} confirmed, {likely} likely{unverified ? `, ${unverified} still to check` : ""}.
        </span>{" "}
        Confirmed means an API or a marker on the page proves it. Likely means the profile address answered, so open it before relying on it.
      </p>
      <div className="flex flex-col">
        {d.accountGroups.map((g) => {
          const sure = g.items.filter((a) => a.confidence === "confirmed").length;
          return (
            <section
              key={g.category}
              className={cn("border-t border-wire py-5 first:border-t-0 first:pt-0", gutter && "grid gap-x-6")}
              style={gutter ? { gridTemplateColumns: `${GUTTER - 24}px minmax(0, 1fr)` } : undefined}
            >
              <div className={cn(gutter ? "pt-1" : "mb-3 flex items-baseline gap-2")}>
                <h3 className="text-body font-[620] text-ink">{g.category}</h3>
                <p className="text-small text-ink-3">
                  {g.items.length} {g.items.length === 1 ? "account" : "accounts"}
                  {sure ? `, ${sure} confirmed` : ""}
                </p>
              </div>
              <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoFlow: "row dense" }}>
                {g.items.map((a) => (
                  <AccountCard
                    key={a.id}
                    account={a}
                    order={index++}
                    wide={cols >= 2 && a.confidence === "confirmed"}
                    selected={a.id === selectedId}
                    onSelect={onSelect}
                    fallbackHandle={seedHandle}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
});

type CardState = "selected" | "alarm" | "confirmed" | "likely" | "unverified";

const CARD_STYLE: Record<CardState, string> = {
  selected: "border-mint-2 bg-plate-hi shadow-bloom",
  alarm: "border-[rgba(255,107,98,.42)] bg-[#1b1312] shadow-bloom-alarm",
  confirmed: "border-wire-hi bg-plate",
  likely: "border-wire bg-plate",
  unverified: "border-dashed border-wire-hi bg-transparent",
};

const GLYPH_STYLE: Record<CardState, string> = {
  selected: "border-mint bg-[rgba(197,253,218,.1)] text-mint",
  alarm: "border-[rgba(255,107,98,.55)] bg-[rgba(255,107,98,.08)] text-alarm",
  confirmed: "border-[rgba(197,253,218,.38)] bg-plate-hi text-mint",
  likely: "border-wire-hi bg-plate-hi text-ink-2",
  unverified: "border-wire bg-plate text-ink-3",
};

function createdOf(a: Entity): string | null {
  const t = a.times?.find((x) => /creat|join|regist/i.test(x.label)) ?? a.times?.[0];
  const at = t ? parseDate(t.at) : null;
  return at ? at.toLocaleDateString(undefined, { month: "short", year: "numeric", timeZone: "UTC" }) : null;
}

const AccountCard = memo(function AccountCard({
  account: a,
  order,
  wide,
  selected,
  onSelect,
  fallbackHandle,
}: {
  account: Entity;
  order: number;
  wide: boolean;
  selected: boolean;
  onSelect: (id: string) => void;
  fallbackHandle?: string;
}) {
  const systemReduce = useReducedMotion();
  const prefReduce = useApp((s) => s.prefs.reduceMotion);
  const reduce = !!systemReduce || prefReduce;
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState(false);
  const rx = useMotionValue(0);
  const ry = useMotionValue(0);
  const lx = useMotionValue(50);
  const ly = useMotionValue(30);
  const rotateX = useSpring(rx, { stiffness: 260, damping: 20, mass: 0.6 });
  const rotateY = useSpring(ry, { stiffness: 260, damping: 20, mass: 0.6 });
  const sheen = useMotionTemplate`radial-gradient(260px circle at ${lx}% ${ly}%, rgba(255,255,255,.075), transparent 62%)`;

  const state: CardState = selected ? "selected" : isAlarm(a) ? "alarm" : (a.confidence ?? "likely");
  const platform = platformOf(a);
  const Glyph = platformGlyph(platform);
  const handle = accountHandle(a, fallbackHandle);
  const url = accountUrl(a);
  const created = createdOf(a);
  const sev = topSeverity(a);
  const others = (a.sources ?? []).filter((s) => s !== a.source);

  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (reduce || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width;
    const py = (e.clientY - r.top) / r.height;
    // wide cards tilt less so the far edge does not swing too much
    const k = wide ? 0.55 : 1;
    ry.set((px - 0.5) * 11 * k);
    rx.set((0.5 - py) * 9);
    lx.set(px * 100);
    ly.set(py * 100);
  };
  const leave = () => {
    setHover(false);
    rx.set(0);
    ry.set(0);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(a.id);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0, y: 18, scale: 0.94 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: "spring", stiffness: 360, damping: 26, delay: Math.min(order, 18) * 0.035 }}
      className={cn("min-w-0", wide && "col-span-2")}
      style={{ perspective: 900 }}
    >
      <motion.div
        ref={ref}
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        aria-label={`${platform} account ${handle}`}
        onClick={() => onSelect(a.id)}
        onKeyDown={key}
        onPointerEnter={() => setHover(true)}
        onPointerMove={move}
        onPointerLeave={leave}
        whileTap={{ scale: 0.985 }}
        style={{ rotateX, rotateY, transformStyle: "preserve-3d" }}
        className={cn(
          "relative flex h-full cursor-default flex-col overflow-hidden rounded-card border p-3.5 transition-[border-color,background-color,box-shadow] duration-200",
          CARD_STYLE[state],
          !selected && state !== "alarm" && "hover:border-wire-hi hover:shadow-float"
        )}
      >
        <motion.span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 transition-opacity duration-300"
          style={{ background: sheen, opacity: hover && !reduce ? 1 : 0 }}
        />

        <div className="relative flex items-start gap-3" style={{ transform: "translateZ(18px)" }}>
          <span className={cn("flex h-9 w-9 flex-none items-center justify-center rounded-tile border transition-colors", GLYPH_STYLE[state])}>
            <Glyph size={18} weight={state === "confirmed" || state === "selected" ? "bold" : "regular"} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-body font-[600] text-ink">{platform}</span>
            <span className="ident block truncate text-small text-ink-2">{handle}</span>
          </span>
          <ConfidenceBadge value={a.confidence} compact />
        </div>

        {wide && (
          <dl className="relative mt-3.5 grid grid-cols-2 gap-x-4 gap-y-1.5 text-small" style={{ transform: "translateZ(10px)" }}>
            <div className="min-w-0">
              <dt className="text-micro text-ink-3">Proven by</dt>
              <dd className="m-0 truncate text-ink-2">{a.method ?? "Not recorded"}</dd>
            </div>
            <div className="min-w-0">
              <dt className="text-micro text-ink-3">{created ? "Created" : "Found by"}</dt>
              <dd className="m-0 truncate text-ink-2">{created ?? a.source ?? "Not recorded"}</dd>
            </div>
          </dl>
        )}

        {sev && (
          <div className="relative mt-3 flex min-w-0 items-center gap-2">
            <SeverityPill value={sev} />
            <span className="truncate text-small text-ink-2">{a.findings?.[0]?.label}</span>
          </div>
        )}

        <div className="relative mt-auto flex items-center gap-2 pt-3" style={{ transform: "translateZ(12px)" }}>
          <span className="min-w-0 flex-1 truncate text-small text-ink-3">
            {wide
              ? others.length
                ? `Also seen by ${others.join(", ")}`
                : created
                  ? `Found by ${a.source ?? "a search"}`
                  : ""
              : created
                ? `Since ${created}`
                : (a.method ?? a.source)}
          </span>
          {url && (
            <Button
              size="sm"
              tone="quiet"
              icon={ArrowSquareOut}
              aria-label={`Open the ${platform} profile in your browser`}
              onClick={(e) => {
                e.stopPropagation();
                void openExternal(url).then((ok) => ok || useApp.getState().toast(LINK_NOT_OPENED, "bad"));
              }}
              className="-mr-1.5"
            >
              Open
            </Button>
          )}
        </div>
      </motion.div>
    </motion.div>
  );
});

/** Plain explanatory paragraph used when a tab has nothing to show. */
export function Quiet({ children }: { children: ReactNode }) {
  return <div className="max-w-[58ch] rounded-card border border-dashed border-wire-hi px-4 py-3.5 text-body leading-[21px] text-ink-2">{children}</div>;
}
