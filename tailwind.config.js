/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: "var(--bg)",
        "bg-raised": "var(--bg-raised)",
        "bg-sunken": "var(--bg-sunken)",
        ink: "var(--ink)",
        "ink-dim": "var(--ink-dim)",
        "ink-faint": "var(--ink-faint)",
        accent: "var(--accent)",
        "accent-glow": "var(--accent-glow)",
        line: "var(--line)",
      },
      fontFamily: {
        sans: ["Geist", "Inter", "system-ui", "sans-serif"],
        mono: ["Geist Mono", "ui-monospace", "monospace"],
      },
      boxShadow: {
        neu: "-6px -6px 16px rgba(255,255,255,0.015), 8px 8px 24px rgba(0,0,0,0.55)",
        "neu-sm": "-3px -3px 8px rgba(255,255,255,0.012), 4px 4px 12px rgba(0,0,0,0.5)",
        "neu-inset": "inset 2px 2px 6px rgba(0,0,0,0.55), inset -2px -2px 6px rgba(255,255,255,0.015)",
        glow: "0 0 24px -4px var(--accent-glow)",
      },
    },
  },
  plugins: [],
};
