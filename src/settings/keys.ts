// What the API keys and Sources sections know about API keys: which key-based services the
// engine has, whether each key is set, and where keys are kept. Values are never held here;
// the engine does not send them back.

import { create } from "zustand";
import { deleteKey, fetchKeys, putKey } from "../engine/api";
import type { KeysOverview } from "../engine/types";
import { readableError } from "./ui";

type Load = { state: "idle" | "loading" } | { state: "ready"; data: KeysOverview } | { state: "error"; message: string };

interface KeysState {
  load: Load;
  /** Ask the engine again. Keeps showing what it had while the answer is on its way. */
  refresh: () => Promise<void>;
  /** Save a key. Resolves with a sentence for the person, or throws one. */
  save: (name: string, value: string) => Promise<string>;
  clear: (name: string) => Promise<string>;
}

let inflight: Promise<void> | null = null;

export const useKeys = create<KeysState>()((set, get) => {
  const markSet = (name: string, isSet: boolean | null) => {
    const cur = get().load;
    if (cur.state !== "ready") return;
    set({ load: { state: "ready", data: { ...cur.data, keys: cur.data.keys.map((k) => (k.name === name ? { ...k, set: isSet } : k)) } } });
  };

  return {
    load: { state: "idle" },

    refresh() {
      if (inflight) return inflight;
      if (get().load.state !== "ready") set({ load: { state: "loading" } });
      inflight = fetchKeys()
        .then((data) => set({ load: { state: "ready", data } }))
        .catch((e) => {
          // a failed refresh keeps a list that was already showing
          if (get().load.state !== "ready") set({ load: { state: "error", message: readableError(e, "The list of API keys could not be read.") } });
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },

    async save(name, value) {
      const isSet = await putKey(name, value);
      markSet(name, isSet);
      return isSet === false ? "The engine did not keep the key. Try again." : "Saved. Sources that use this key run from the next lookup.";
    },

    async clear(name) {
      const isSet = await deleteKey(name);
      markSet(name, isSet);
      return isSet ? "The key is still there. Try again." : "Removed. Sources that use this key are skipped until you add one.";
    },
  };
});
