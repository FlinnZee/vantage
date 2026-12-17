// A result card as the board draws it up close (ported from the app's
// EntityNode card: .vn-card, its tones and its footer).

import type { CSSProperties } from "react";
import type { Entity, EntityType } from "@app/engine/types";
import { TYPE_META, isAlarm, topSeverity } from "@app/lib/entity";
import { cn } from "@app/lib/cn";
import { ConfidenceBadge } from "./Badge";
import { TypeTile } from "./Tile";

const CARD_TYPE: Partial<Record<EntityType, string>> = { service: "Service", crypto: "Crypto" };

export function EntityCard({ e, lead, className, style }: { e: Entity; lead?: boolean; className?: string; style?: CSSProperties }) {
  const tone = e.seed ? "seed" : isAlarm(e) || e.type === "breach" ? "alarm" : undefined;
  const sev = topSeverity(e);
  const findings = e.findings?.length ?? 0;
  const sources = (e.sources ?? (e.source ? [e.source] : [])).filter((s) => s !== "input").length;
  const sub = e.type === "account" ? e.props?.category : e.type === "person" ? e.props?.company : undefined;
  return (
    <div
      className={cn("card", className)}
      data-tone={tone}
      style={{ ...style, ...(tone === "alarm" && sev ? ({ "--tint": `var(--sev-${sev})` } as CSSProperties) : null) }}
    >
      <div className="card-head">
        <TypeTile type={e.type} size={e.seed ? 42 : 36} state={tone === "seed" ? "seed" : tone === "alarm" ? "alarm" : "idle"} className="tt-bevel" />
        <div className="card-text">
          <div className="card-kind">
            <span>{e.seed ? `${TYPE_META[e.type].one} you searched` : (CARD_TYPE[e.type] ?? TYPE_META[e.type].one)}</span>
            {!e.seed && <ConfidenceBadge value={e.confidence} compact />}
          </div>
          <div className={cn("card-label", e.seed && "card-label-seed")}>{e.label}</div>
          {sub && <div className="card-sub">{sub}</div>}
        </div>
      </div>
      {(sources > 0 || findings > 0) && (
        <div className="card-foot">
          {sources > 0 && (
            <span className="card-sources">
              <span className="card-dots" aria-hidden>
                {Array.from({ length: Math.min(sources, 4) }, (_, i) => (
                  <span key={i} />
                ))}
              </span>
              {sources === 1 ? "1 source" : `${sources} sources`}
            </span>
          )}
          {findings > 0 && sev && (
            <span className="card-findings" data-sev={sev}>
              <span className="card-findings-glyph" aria-hidden />
              {findings === 1 ? "1 finding" : `${findings} findings`}
            </span>
          )}
        </div>
      )}
      {lead && <span className="lead-sq" aria-hidden />}
    </div>
  );
}
