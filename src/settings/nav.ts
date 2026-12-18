import { create } from "zustand";
import { useApp } from "../store/app";

export type SettingsSection = "engine" | "sources" | "keys" | "investigation" | "appearance" | "updates" | "data" | "about";

interface SettingsNav {
  section: SettingsSection;
  /** an API key name the keys section should bring into view, e.g. after "Add key" on a source */
  focusKey?: string;
}

/** Which settings section is showing. Kept outside the app store so other places can deep-link into one. */
export const useSettingsNav = create<SettingsNav>(() => ({ section: "engine" }));

export function openSettings(section?: SettingsSection): void {
  if (section) useSettingsNav.setState({ section, focusKey: undefined });
  useApp.getState().setSettings(true);
}

/** Open Settings at API keys, with the given key's row in view and its field ready to paste into. */
export function openKeySettings(name?: string): void {
  useSettingsNav.setState({ section: "keys", focusKey: name });
  useApp.getState().setSettings(true);
}
