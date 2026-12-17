import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { isTauri } from "./engine/api";
import "./styles/base.css";
import { useApp } from "./store/app";

// handy for poking at state from devtools while developing
if (import.meta.env.DEV) (window as unknown as { __vantage: typeof useApp }).__vantage = useApp;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);

// the window starts hidden so there is no white flash; show it once React has painted
if (isTauri()) {
  requestAnimationFrame(() =>
    requestAnimationFrame(async () => {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const w = getCurrentWindow();
      await w.show();
      await w.setFocus();
    })
  );
}

// stop the webview's own context menu everywhere except text fields
window.addEventListener("contextmenu", (e) => {
  const t = e.target as HTMLElement;
  if (!["INPUT", "TEXTAREA"].includes(t.tagName) && !t.isContentEditable) e.preventDefault();
});

// A file or link dropped where nothing takes it makes the webview open it in place of the app,
// which ends the session. The board takes photos and cancels its own drops before these run;
// text fields keep taking dropped text.
function strayDrop(e: DragEvent): boolean {
  if (e.defaultPrevented) return false;
  if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) return true;
  const t = e.target as HTMLElement | null;
  return !t || !(["INPUT", "TEXTAREA"].includes(t.tagName) || t.isContentEditable);
}
window.addEventListener("dragover", (e) => {
  if (!strayDrop(e)) return;
  e.preventDefault();
  // show that it cannot be dropped here
  if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
});
window.addEventListener("drop", (e) => {
  if (strayDrop(e)) e.preventDefault();
});
