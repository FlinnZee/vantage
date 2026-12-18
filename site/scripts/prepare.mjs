// Copies the three latin font files the site uses into public/fonts, so they are
// served from a fixed path that index.html can preload. Run before dev and build.
import { copyFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const modules = new URL("../../node_modules/@fontsource-variable/", import.meta.url);
const out = new URL("../public/fonts/", import.meta.url);

const FONTS = [
  ["funnel-display/files/funnel-display-latin-wght-normal.woff2", "funnel-display.woff2"],
  ["mona-sans/files/mona-sans-latin-standard-normal.woff2", "mona-sans.woff2"],
  ["martian-mono/files/martian-mono-latin-standard-normal.woff2", "martian-mono.woff2"],
];

mkdirSync(out, { recursive: true });
for (const [from, to] of FONTS) copyFileSync(new URL(from, modules), new URL(to, out));
console.log(`fonts ready in ${fileURLToPath(out)}`);
