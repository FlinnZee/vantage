// Update check state, shared by the Updates section and the quiet check at launch.

import { useEffect } from "react";
import { create } from "zustand";
import { isTauri } from "../engine/api";
import { checkForUpdate, type UpdateInfo } from "../engine/update";
import { LINK_NOT_OPENED, openExternal } from "../lib/pivot";
import { useApp } from "../store/app";

interface UpdateState {
  checking: boolean;
  info: UpdateInfo | null;
  checkedAt: number | null;
}

export const useUpdates = create<UpdateState>(() => ({ checking: false, info: null, checkedAt: null }));

export async function runUpdateCheck(fresh = false): Promise<UpdateInfo | null> {
  if (useUpdates.getState().checking) return null;
  useUpdates.setState({ checking: true });
  const info = await checkForUpdate({ fresh });
  useUpdates.setState({ checking: false, info, checkedAt: Date.now() });
  return info;
}

/** Open a release page in the browser, and say so when it did not open. */
export async function openReleasePage(url: string): Promise<void> {
  if (!(await openExternal(url))) useApp.getState().toast(LINK_NOT_OPENED, "bad");
}

const LAUNCH_DELAY_MS = 5000;
let launchChecked = false;

async function launchCheck(): Promise<void> {
  if (launchChecked) return;
  launchChecked = true;
  if (!useApp.getState().prefs.updateCheck) return;
  const info = await runUpdateCheck();
  if (info?.hasUpdate && info.latest) {
    useApp.getState().toast(`Vantage ${info.latest} is available. You have ${info.current}.`, "neutral", {
      label: "View release",
      run: () => void openReleasePage(info.url),
    });
  }
}

/**
 * Once per launch, a few seconds after start, have the lookup engine ask GitHub whether
 * there is a newer release, and say so with a toast. Only in the desktop app, and only
 * when the person has left the setting on.
 */
export function useLaunchUpdateCheck(): void {
  useEffect(() => {
    if (launchChecked || !isTauri()) return;
    let stop: (() => void) | undefined;
    const t = window.setTimeout(() => {
      // A cold engine start can take longer than the delay. Wait for it instead of recording
      // it as not running; if it never comes up, this launch goes without a check.
      if (useApp.getState().backend.status === "online") return void launchCheck();
      stop = useApp.subscribe((s) => {
        if (s.backend.status !== "online") return;
        stop?.();
        void launchCheck();
      });
    }, LAUNCH_DELAY_MS);
    return () => {
      window.clearTimeout(t);
      stop?.();
    };
  }, []);
}
