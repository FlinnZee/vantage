import { useEffect } from "react";
import { useApp, type View } from "../store/app";

const VIEW_KEYS: Record<string, View> = { "1": "board", "2": "profile", "3": "globe", "4": "timeline", "5": "table" };

function typing(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/** App-wide keyboard shortcuts. Board-specific keys live in the board itself. */
export function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useApp.getState();
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (mod && k === "k") {
        e.preventDefault();
        s.setPalette(!s.paletteOpen);
        return;
      }
      if (mod && k === "n") {
        e.preventDefault();
        s.newCase();
        return;
      }
      if (mod && k === "b") {
        e.preventDefault();
        s.toggleRail();
        return;
      }
      if (mod && k === "i") {
        e.preventDefault();
        s.setInspector({ open: !s.inspector.open });
        return;
      }
      if (mod && k === ",") {
        e.preventDefault();
        s.setSettings(true);
        return;
      }
      if (typing(e.target) || mod || e.altKey) return;
      if (VIEW_KEYS[e.key] && !s.paletteOpen && !s.settingsOpen) {
        s.setView(VIEW_KEYS[e.key]);
        return;
      }
      // Escape belongs to an open dialog or menu first; it should not also drop the selection behind it
      if (e.key === "Escape" && s.selectedId && !document.querySelector('[aria-modal="true"], [role="menu"]')) s.select(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
