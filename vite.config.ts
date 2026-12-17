import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Heavy libraries get their own chunks so the shell paints before the 3D and
// graph code has finished parsing, and views that never touch them do not wait
// on them.
const VENDOR_CHUNKS: Record<string, string[]> = {
  "vendor-react": ["react", "react-dom", "scheduler", "zustand", "use-sync-external-store"],
  "vendor-three": ["three", "@react-three/fiber", "@react-three/drei"],
  "vendor-flow": ["@xyflow/react", "@xyflow/system"],
  "vendor-motion": ["motion", "framer-motion", "motion-dom", "motion-utils"],
};

const CHUNK_BY_PACKAGE = new Map(
  Object.entries(VENDOR_CHUNKS).flatMap(([chunk, pkgs]) => pkgs.map((pkg) => [pkg, chunk] as const)),
);

function packageName(id: string): string | null {
  const path = id.replace(/\\/g, "/");
  const at = path.lastIndexOf("/node_modules/");
  if (at === -1) return null;
  const [scope, name] = path.slice(at + "/node_modules/".length).split("/");
  return scope.startsWith("@") ? `${scope}/${name}` : scope;
}

// The config runs under Node, but @types/node is not a dependency of this project.
declare const process: { env: Record<string, string | undefined> };

// Tauri sets TAURI_ENV_DEBUG for `tauri dev` and `tauri build --debug`.
const debugBuild = !!process.env.TAURI_ENV_DEBUG;

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  envPrefix: ["VITE_"],
  server: {
    port: 5123,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/backend/**"] },
  },
  build: {
    // WebView2 is evergreen Chromium; WebKitGTK and WKWebView on supported
    // systems handle ES2021 as well.
    target: "es2021",
    sourcemap: debugBuild,
    minify: debugBuild ? false : "esbuild",
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const pkg = packageName(id);
          return pkg ? CHUNK_BY_PACKAGE.get(pkg) : undefined;
        },
      },
    },
  },
});
