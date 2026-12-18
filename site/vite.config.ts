import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// The site lives in site/ and borrows the app's own modules (demo case, input
// detection, report exporter, 3D tiles) through the @app alias.
const root = fileURLToPath(new URL(".", import.meta.url));
const appSrc = fileURLToPath(new URL("../src", import.meta.url));

// Exactly what the page uses: its own files, the GitHub release lookup, and
// data: URLs for the icon textures drawn into the 3D scene. (The sample report is
// a blob: download link, which is a navigation, not an image.)
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "media-src 'self'",
  "connect-src 'self' https://api.github.com",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

// Every Phosphor icon carries all six weights. The page draws every icon in the
// regular weight, and only these in another: the seed's At (bold, on the hero
// hub's lens and on the seed tile), the recording's Play and Pause (bold), and
// the hub's lens (light). Using another weight anywhere means adding it here.
const ICON_WEIGHTS: Record<string, string[]> = {
  At: ["bold"],
  Play: ["bold"],
  Pause: ["bold"],
  MagnifyingGlass: ["light"],
};
const ICON_DEF = /[\\/]@phosphor-icons[\\/]react[\\/]dist[\\/]defs[\\/]([^\\/]+)\.es\.js$/;
const ICON_WEIGHT_ENTRY = /\n {2}\[\n {4}"(bold|duotone|fill|light|regular|thin)",\n[\s\S]*?\n {2}\],?/g;

/** Drops the icon weights the page never draws from the bundle (two thirds of every icon's paths). */
function iconWeights(): Plugin {
  return {
    name: "vantage-site-icon-weights",
    apply: "build",
    transform(code, id) {
      const icon = ICON_DEF.exec(id)?.[1];
      if (!icon) return null;
      const keep = new Set(["regular", ...(ICON_WEIGHTS[icon] ?? [])]);
      return { code: code.replace(ICON_WEIGHT_ENTRY, (entry, weight: string) => (keep.has(weight) ? entry : "")), map: null };
    },
  };
}

/** Adds the CSP meta tag to the built page only: the dev server injects inline styles for HMR. */
function csp(): Plugin {
  return {
    name: "vantage-site-csp",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: (html) => html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
    },
  };
}

export default defineConfig({
  root,
  base: "/vantage/",
  // its own dependency cache, so the app's dev server keeps its own
  cacheDir: fileURLToPath(new URL("../node_modules/.vite-site", import.meta.url)),
  publicDir: "public",
  plugins: [react(), iconWeights(), csp()],
  resolve: {
    alias: { "@app": appSrc },
  },
  server: {
    fs: { allow: [fileURLToPath(new URL("..", import.meta.url))] },
  },
  build: {
    outDir: "../dist-site",
    emptyOutDir: true,
    target: "es2021",
    // the 3D scene is a lazy chunk; nothing else is large
    chunkSizeWarningLimit: 700,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return "react";
        },
      },
    },
  },
});
