// The Vantage mark: two sightlines from fixed joints converging on one lit node.
// A vantage point, a V, and a link graph in one drawing.

interface Props {
  size?: number;
  className?: string;
  /** dim the node, used while the engine is offline */
  idle?: boolean;
}

export function LogoMark({ size = 20, className, idle }: Props) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={className} aria-hidden="true">
      <g stroke="currentColor" strokeWidth="2.1" fill="none">
        <line x1="8.6" y1="9.4" x2="15.1" y2="20.6" />
        <line x1="23.4" y1="9.4" x2="16.9" y2="20.6" />
        <rect x="5.4" y="5.4" width="6.2" height="6.2" rx="1.3" fill="var(--ground)" strokeWidth="1.8" />
        <rect x="20.4" y="5.4" width="6.2" height="6.2" rx="1.3" fill="var(--ground)" strokeWidth="1.8" />
      </g>
      <rect
        x="12.2"
        y="19.2"
        width="7.6"
        height="7.6"
        rx="1.8"
        fill={idle ? "var(--ink-3)" : "var(--mint)"}
        style={idle ? undefined : { filter: "drop-shadow(0 0 4px rgba(143,227,176,.7))" }}
      />
    </svg>
  );
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={className} style={{ fontStretch: "118%", fontWeight: 680, letterSpacing: "-0.02em" }}>
      Vantage
    </span>
  );
}
