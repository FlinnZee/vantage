import { create } from "zustand";
import { useApp } from "../store/app";

export type SettingsSection = "engine" | "sources" | "investigation" | "appearance" | "updates" | "data" | "about";

/** Which settings section is showing. Kept outside the app store so other places can deep-link into one. */
export const useSettingsNav = create<{ section: SettingsSection }>(() => ({ section: "engine" }));

export function openSettings(section?: SettingsSection): void {
  if (section) useSettingsNav.setState({ section });
  useApp.getState().setSettings(true);
}
