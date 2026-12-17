import { motion } from "motion/react";

/**
 * Launch moment: the two joints drop in, the sightlines draw toward the node,
 * the node lights. Plays once per launch while cases load.
 */
export function Splash() {
  const spring = { type: "spring" as const, stiffness: 420, damping: 22 };
  return (
    <motion.div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-ground"
      exit={{ opacity: 0, scale: 1.03, transition: { duration: 0.45, ease: [0.16, 1, 0.3, 1] } }}
    >
      <div className="dot-field dot-field-fade absolute inset-0 opacity-70" />
      <div className="relative flex flex-col items-center">
        <svg width="132" height="132" viewBox="0 0 32 32" className="overflow-visible">
          <defs>
            <radialGradient id="splash-bloom">
              <stop offset="0" stopColor="#8fe3b0" stopOpacity="0.7" />
              <stop offset="1" stopColor="#4e8b5f" stopOpacity="0" />
            </radialGradient>
          </defs>
          <motion.circle
            cx="16"
            cy="23"
            r="11"
            fill="url(#splash-bloom)"
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ delay: 0.62, duration: 0.7, ease: [0.16, 1, 0.3, 1] }}
            style={{ transformOrigin: "16px 23px" }}
          />
          <g stroke="#e8e8e8" strokeWidth="1.6" fill="none">
            <motion.path
              d="M8.6 9.4 L15.1 20.6"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ delay: 0.28, duration: 0.38, ease: [0.65, 0, 0.35, 1] }}
            />
            <motion.path
              d="M23.4 9.4 L16.9 20.6"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ delay: 0.34, duration: 0.38, ease: [0.65, 0, 0.35, 1] }}
            />
          </g>
          {[5.4, 20.4].map((x, i) => (
            <motion.rect
              key={x}
              x={x}
              y="5.4"
              width="6.2"
              height="6.2"
              rx="1.3"
              fill="#0e0e0e"
              stroke="#e8e8e8"
              strokeWidth="1.4"
              initial={{ scale: 0, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              transition={{ ...spring, delay: 0.05 + i * 0.08 }}
              style={{ transformOrigin: `${x + 3.1}px 8.5px` }}
            />
          ))}
          <motion.rect
            x="12.2"
            y="19.2"
            width="7.6"
            height="7.6"
            rx="1.8"
            fill="#c5fdda"
            initial={{ scale: 0 }}
            animate={{ scale: 1 }}
            transition={{ type: "spring", stiffness: 520, damping: 16, delay: 0.62 }}
            style={{ transformOrigin: "16px 23px" }}
          />
        </svg>
        <motion.div
          className="mt-7 text-[30px] text-ink"
          style={{ fontStretch: "125%", fontWeight: 700, letterSpacing: "-0.03em" }}
          initial={{ opacity: 0, y: 10, filter: "blur(6px)" }}
          animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
          transition={{ delay: 0.78, duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        >
          Vantage
        </motion.div>
        <motion.div
          className="mt-1.5 text-small text-ink-3"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1.0, duration: 0.4 }}
        >
          by dr.v0id
        </motion.div>
      </div>
    </motion.div>
  );
}
