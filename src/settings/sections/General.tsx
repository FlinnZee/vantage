import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useApp } from "../../store/app";
import { Segmented, Switch } from "../../ui/controls";
import { Group, Row, SectionHead } from "../ui";

const DEPTH_TEXT: Record<1 | 2 | 3, { title: string; body: string }> = {
  1: { title: "Only what you search", body: "Every source looks at the thing you typed, and stops there. Expand any result by hand to go further." },
  2: { title: "One hop further", body: "Confirmed emails, domains, IP addresses and wallets that turn up are searched as well. Takes longer, finds more." },
  3: { title: "Two hops further", body: "Follows the leads of the leads. Slow, noisy, and best saved for when the first two levels came back thin." },
};

export function InvestigationSection() {
  const depth = useApp((s) => s.prefs.depth);
  const autoLayout = useApp((s) => s.prefs.autoLayout);
  const setPrefs = useApp((s) => s.setPrefs);
  return (
    <div>
      <SectionHead title="Investigation">How far a search goes on its own, and how the board behaves while results arrive.</SectionHead>
      <Group>
        <Row
          title="Default depth"
          help="Used by every new search. The depth control above the board changes the same setting."
          control={
            <Segmented
              layoutKey="settings-depth"
              value={String(depth) as "1" | "2" | "3"}
              onChange={(v) => setPrefs({ depth: Number(v) as 1 | 2 | 3 })}
              options={[
                { value: "1", label: "1" },
                { value: "2", label: "2" },
                { value: "3", label: "3" },
              ]}
            />
          }
        >
          <div className="relative overflow-hidden rounded-tile border border-wire bg-ground px-3.5 py-3">
            <DepthDiagram depth={depth} />
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={depth}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -3 }}
                transition={{ duration: 0.16 }}
                className="mt-3"
              >
                <div className="text-body text-ink">{DEPTH_TEXT[depth].title}</div>
                <div className="mt-0.5 text-small leading-[17px] text-ink-3">{DEPTH_TEXT[depth].body}</div>
              </motion.div>
            </AnimatePresence>
          </div>
        </Row>
        <Row
          title="Tidy the board as results arrive"
          help="New results are placed next to whatever found them and the board relaxes so nothing overlaps. Pinned results stay where you put them."
          control={<Switch checked={autoLayout} onChange={(v) => setPrefs({ autoLayout: v })} label="Tidy the board as results arrive" />}
        />
      </Group>
    </div>
  );
}

/** The seed and its rings of leads; the rings that a search follows are lit. */
function DepthDiagram({ depth }: { depth: 1 | 2 | 3 }) {
  const rings = [
    { n: 5, r: 0 },
    { n: 7, r: 1 },
    { n: 9, r: 2 },
  ];
  const W = 500;
  const cy = 34;
  return (
    <svg viewBox={`0 0 ${W} 68`} className="block h-[68px] w-full" aria-hidden>
      <line x1={44} y1={cy} x2={W - 30} y2={cy} stroke="var(--wire)" />
      {rings.map(({ n, r }) => {
        const x0 = 118 + r * 150;
        const lit = r < depth;
        return (
          <g key={r}>
            {Array.from({ length: n }).map((_, i) => {
              const y = cy + (i - (n - 1) / 2) * 7.2;
              return <line key={i} x1={x0 - 46} y1={cy} x2={x0 + 2} y2={y} stroke={lit ? "rgba(197,253,218,.28)" : "var(--wire)"} />;
            })}
            {Array.from({ length: n }).map((_, i) => {
              const y = cy + (i - (n - 1) / 2) * 7.2;
              return (
                <motion.rect
                  key={i}
                  x={x0}
                  y={y - 2.5}
                  width={5}
                  height={5}
                  rx={1.4}
                  initial={false}
                  animate={{ fill: lit ? "#c5fdda" : "#0e0e0e", stroke: lit ? "#c5fdda" : "#3a3a3a" }}
                  transition={{ delay: lit ? r * 0.06 + i * 0.012 : 0, duration: 0.2 }}
                />
              );
            })}
          </g>
        );
      })}
      <rect x={36} y={cy - 8} width={16} height={16} rx={4.5} fill="rgba(197,253,218,.12)" stroke="var(--mint)" />
    </svg>
  );
}

export function AppearanceSection() {
  const reduceMotion = useApp((s) => s.prefs.reduceMotion);
  const setPrefs = useApp((s) => s.setPrefs);
  const [systemReduced, setSystemReduced] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const on = () => setSystemReduced(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);

  return (
    <div>
      <SectionHead title="Appearance and motion">Vantage is built dark on purpose: colour is kept for things that need your attention.</SectionHead>
      <Group>
        <Row
          title="Reduce motion"
          help="Panels and results appear in place instead of springing in, and the globe stops turning on its own."
          control={<Switch checked={reduceMotion} onChange={(v) => setPrefs({ reduceMotion: v })} label="Reduce motion" />}
        >
          {systemReduced && !reduceMotion && (
            <p className="text-small text-ink-2">Your system already asks apps to reduce motion, and Vantage follows it even with this off.</p>
          )}
        </Row>
        <Row title="What the colours mean" help="Types are told apart by their icon. Colour only ever says something about state.">
          <ul className="flex flex-col gap-2">
            <Legend swatch="var(--mint)" glow>
              What you searched, what is selected, what is confirmed
            </Legend>
            <Legend swatch="var(--ink-3)">Everything else found along the way</Legend>
            <Legend swatch="var(--sev-critical)">A critical finding</Legend>
            <Legend swatch="var(--sev-high)">A high finding</Legend>
            <Legend swatch="var(--sev-medium)">A medium finding, worth checking</Legend>
            <Legend swatch="var(--sev-low)">A low finding, mostly context</Legend>
          </ul>
        </Row>
      </Group>
    </div>
  );
}

function Legend({ swatch, glow, children }: { swatch: string; glow?: boolean; children: string }) {
  return (
    <li className="flex items-start gap-2.5 text-small text-ink-2">
      <span
        className="mt-[5px] h-[7px] w-[7px] flex-none rounded-[2px]"
        style={{ background: swatch, boxShadow: glow ? "0 0 10px -1px var(--mint-3)" : undefined }}
      />
      {children}
    </li>
  );
}
