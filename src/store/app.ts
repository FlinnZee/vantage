// The app store. One open case at a time; runs keep writing into the case they
// were started from even if you switch away, and nothing ever writes back an old
// snapshot — every change is a functional update on the latest state.

import { create } from "zustand";
import { fetchSources, health, isTauri, onBackendExited, openRun, restartBackend, waitForBackend } from "../engine/api";
import type { ActivityItem, CaseMeta, Edge, Entity, EntityType, Health, InputKind, NoteItem, RunEvent, SourceInfo, SourceState } from "../engine/types";
import { resolveKind } from "../lib/detect";
import { entityId, localId } from "../lib/ids";
import { plural } from "../lib/format";
import {
  applyBatch,
  blankCase,
  cleanTag,
  hasContent,
  isManual,
  linkBetween,
  manualEdgeId,
  metaOf,
  parseCaseFile,
  pushActivity,
  removeEntities,
  restoreMarks,
  withHidden,
  withLink,
  withoutLink,
  withTags,
  withTargets,
  type Case,
  type LinkEdge,
  type Marks,
  type PhotoItem,
} from "./merge";
import {
  clearCases,
  deleteCase as dbDeleteCase,
  loadCase,
  loadIndex,
  readLocal,
  readLocalRaw,
  saveCase,
  saveCaseWhenDue,
  saveIndex,
  settled,
  updateStoredCase,
  writeLocal,
} from "./persist";

export type View = "board" | "profile" | "globe" | "timeline" | "table";
export type InspectorTab = "details" | "findings" | "activity";
export type BackendStatus = "booting" | "online" | "offline";

export interface RunSource {
  key: string;
  source_id: string;
  name: string;
  entity_id: string;
  depth: number;
  state: SourceState;
  count?: number;
  ms?: number;
  error?: string;
}

export interface Run {
  id: string;
  caseId: string;
  kind: "investigate" | "expand";
  /** what was searched or expanded, for display */
  label: string;
  entityId?: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "done" | "cancelled" | "failed";
  sources: Record<string, RunSource>;
  found: number;
  error?: string;
  truncated?: boolean;
}

export interface Prefs {
  depth: 1 | 2 | 3;
  reduceMotion: boolean;
  /** relax the board with a force pass after each batch */
  autoLayout: boolean;
  /** check GitHub for a newer release on launch */
  updateCheck: boolean;
}

/** Everything removeEntities drops for a set of ids, so it can be put back. */
export interface RemovedSnapshot {
  /** the case they were removed from; undo puts them back there even after a switch */
  caseId: string;
  entities: Entity[];
  edges: Edge[];
  positions: Record<string, { x: number; y: number }>;
  pinned: string[];
  seedId?: string;
  /** tags, targets and hidden marks the entities had (2.1) */
  marks?: Marks;
}

export interface Toast {
  id: string;
  text: string;
  tone: "neutral" | "good" | "bad";
  action?: { label: string; run: () => void };
}

interface AppState {
  ready: boolean;
  index: CaseMeta[];
  doc: Case;
  view: View;
  selectedId: string | null;
  /** a photo on the board picked for the inspector; never set together with selectedId */
  selectedPhoto: string | null;
  inspector: { open: boolean; tab: InspectorTab };
  railOpen: boolean;
  paletteOpen: boolean;
  settingsOpen: boolean;
  onboarding: { open: boolean; tour: boolean };
  backend: { status: BackendStatus; version?: string; sources: SourceInfo[] };
  runs: Record<string, Run>;
  prefs: Prefs;
  toasts: Toast[];
  /** bumps when the board should re-fit (new case opened, layout reset) */
  fitTick: number;

  boot: () => Promise<void>;
  newCase: () => void;
  openCase: (id: string) => Promise<void>;
  renameCase: (id: string, name: string) => void;
  deleteCase: (id: string) => Promise<void>;
  /** Stop every run and remove every case from this machine, including records the list lost track of. */
  deleteAllCases: () => Promise<void>;
  /** Write the open case to storage now instead of after the save delay. */
  flushSave: () => Promise<void>;
  duplicateCase: (id: string) => Promise<void>;
  importCase: (text: string) => Promise<void>;
  openDemo: () => Promise<void>;

  investigate: (value: string, kind: InputKind) => string | null;
  expand: (entityId: string, sources?: string[]) => string | null;
  cancelRun: (runId: string) => void;
  cancelAll: () => void;

  select: (id: string | null) => void;
  setView: (v: View) => void;
  // These write to `caseId` when given, whether or not it is open, and to the open case otherwise.
  // Pass it from anything that can finish after a case switch (undo, slow file reads).
  setPositions: (updates: Record<string, { x: number; y: number }>, caseId?: string) => void;
  resetLayout: () => void;
  addNote: (x: number, y: number, text?: string, caseId?: string) => string;
  updateNote: (id: string, patch: Partial<NoteItem>, caseId?: string) => void;
  removeNote: (id: string, caseId?: string) => void;
  addImage: (img: Omit<PhotoItem, "id" | "createdAt">, location?: Entity, caseId?: string) => string;
  removeImage: (id: string, caseId?: string) => void;
  /** `touch: false` stores the change without counting it as an edit (a hash worked out on opening). */
  updateImage: (id: string, patch: Partial<Omit<PhotoItem, "id" | "createdAt" | "thumb">>, caseId?: string, touch?: boolean) => void;
  addEntity: (type: EntityType, value: string, opts?: { label?: string; linkTo?: string; x?: number; y?: number }) => string;
  removeEntities: (ids: string[]) => void;
  /** Put back what removeEntities took out, into the case it came from (used by the undo toast). */
  restoreEntities: (snap: RemovedSnapshot) => void;
  togglePin: (id: string) => void;

  // 2.1: things a person marks by hand
  addTag: (ids: string[], tag: string) => void;
  removeTag: (ids: string[], tag: string) => void;
  setTarget: (ids: string[], on: boolean) => void;
  /** Hide entities on the board; the other views still list them. */
  hideOnBoard: (ids: string[]) => void;
  showOnBoard: (ids: string[] | "all") => void;
  /** Draw a link by hand. Returns the link's id, or null when the two are already linked or cannot be. */
  addLink: (source: string, target: string, label: string) => string | null;
  renameLink: (id: string, label: string) => void;
  /** Take out a hand-drawn link. Returns it, for undo. */
  removeLink: (id: string) => LinkEdge | null;
  /** Fold in entities found on this machine (a dropped file), with spots for them and a line in the log. */
  addFound: (entities: Entity[], edges: Edge[], opts: { caseId?: string; positions?: Record<string, { x: number; y: number }>; activity?: string; entityId?: string }) => void;
  selectPhoto: (id: string | null) => void;

  setInspector: (p: Partial<AppState["inspector"]>) => void;
  toggleRail: () => void;
  setPalette: (open: boolean) => void;
  setSettings: (open: boolean) => void;
  toast: (text: string, tone?: Toast["tone"], action?: Toast["action"]) => void;
  dismissToast: (id: string) => void;
  finishOnboarding: (startTour: boolean) => void;
  endTour: () => void;
  replayOnboarding: () => void;
  setPrefs: (p: Partial<Prefs>) => void;
  refreshSources: () => Promise<void>;
  /** Check on the lookup engine right away instead of waiting for the next poll. */
  retryBackend: () => Promise<void>;
}

const DEFAULT_PREFS: Prefs = { depth: 1, reduceMotion: false, autoLayout: true, updateCheck: true };
const ONBOARDED_KEY = "onboarded";
const ONBOARDED_VERSION = "2";

const SAVE_QUIET_MS = 350;
// a busy run never goes quiet for that long, so the open case is still written this often
const SAVE_MAX_WAIT_MS = 2000;
const RUN_HISTORY = 24;
// an engine that stays up this long has recovered; later crashes get the full set of restarts again
const STABLE_MS = 60_000;

// distinct results each running search has returned so far, for its live count

const runFound = new Map<string, { root: string; ids: Set<string> }>();

const controllers = new Map<string, () => void>();
// Cases that are gone. A pending save, a late run event or an undo could otherwise write one
// back after its record was deleted, leaving it on disk where no list shows it.
const deleted = new Set<string>();
// Copies of cases just left, held until their write comes up. A run event still queued ahead
// of that write goes into the held copy; written to the stored one, the held copy would replace it.
const parked = new Map<string, Case>();
let saveTimer: number | undefined;
// when the open case first changed since it was last written; undefined when it is saved
let unsavedSince: number | undefined;
let indexTimer: number | undefined;
let restarting: Promise<boolean> | null = null;

export const useApp = create<AppState>()((set, get) => {
  // ---------- persistence ----------
  function scheduleSave() {
    const now = Date.now();
    unsavedSince ??= now;
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => void saveOpen(), Math.max(0, Math.min(SAVE_QUIET_MS, unsavedSince + SAVE_MAX_WAIT_MS - now)));
  }

  /** Forget the pending save of the open case. Returns whether there was one. */
  function cancelSave(): boolean {
    const pending = unsavedSince !== undefined;
    window.clearTimeout(saveTimer);
    saveTimer = undefined;
    unsavedSince = undefined;
    return pending;
  }

  function saveOpen(): Promise<void> {
    const pending = cancelSave();
    return writeOut(get().doc, pending);
  }

  /** Write a case out now, unless it is gone or there is nothing to write. */
  function writeOut(doc: Case, pending: boolean): Promise<void> {
    if (deleted.has(doc.id)) return Promise.resolve();
    if (doc.demo && !Object.keys(doc.entities).length) return Promise.resolve();
    if (!pending && !hasContent(doc)) return Promise.resolve();
    upsertMeta(doc);
    if (doc.id === get().doc.id) return saveCase(doc);
    parked.set(doc.id, doc);
    return saveCaseWhenDue(doc.id, () => {
      const latest = parked.get(doc.id);
      parked.delete(doc.id);
      return deleted.has(doc.id) ? undefined : latest;
    });
  }

  function upsertMeta(doc: Case) {
    if (deleted.has(doc.id)) return;
    const meta = metaOf(doc);
    // an empty untitled case does not deserve a slot in the list yet
    const listed = hasContent(doc) || meta.name !== "Untitled case";
    set((s) => {
      const rest = s.index.filter((m) => m.id !== meta.id);
      return { index: listed ? [meta, ...rest].sort((a, b) => b.updatedAt - a.updatedAt) : rest };
    });
    // armed once rather than pushed back on every change, so a run streaming into a closed
    // case cannot keep the list from ever being written
    indexTimer ??= window.setTimeout(() => {
      indexTimer = undefined;
      void saveIndex(get().index);
    }, 200);
  }

  /** Apply a change to a case, wherever it lives. */
  function mutateCase(caseId: string, fn: (d: Case) => Case) {
    if (deleted.has(caseId)) return;
    if (get().doc.id === caseId) {
      set((s) => ({ doc: fn(s.doc) }));
      scheduleSave();
      return;
    }
    // Where the change goes is decided again when the write comes up. While it waited, the case
    // may have been opened (and its open copy is saved over the stored one later), or opened and
    // left again (and its held copy is waiting to be written over it).
    void updateStoredCase(caseId, (d) => {
      if (deleted.has(caseId)) return undefined;
      if (get().doc.id === caseId) {
        set((s) => ({ doc: fn(s.doc) }));
        scheduleSave();
        return undefined;
      }
      const held = parked.get(caseId);
      if (held) {
        const next = fn(held);
        parked.set(caseId, next);
        upsertMeta(next);
        return undefined;
      }
      return fn(d);
    }).then((d) => d && upsertMeta(d));
  }

  function mutateActive(fn: (d: Case) => Case) {
    mutateCase(get().doc.id, fn);
  }

  function act(kind: ActivityItem["kind"], text: string, extra: Partial<ActivityItem> = {}): ActivityItem {
    return { id: localId("a"), at: Date.now(), kind, text, ...extra };
  }

  function patchRun(runId: string, fn: (r: Run) => Run) {
    set((s) => (s.runs[runId] ? { runs: { ...s.runs, [runId]: fn(s.runs[runId]) } } : s));
  }

  /** Forget the oldest finished runs. A run still going is kept: its results and its Stop button depend on it. */
  function trimRuns() {
    const runs = Object.values(get().runs);
    if (runs.length <= RUN_HISTORY) return;
    const finished = runs.filter((r) => r.status !== "running").sort((a, b) => a.startedAt - b.startedAt);
    const drop = new Set(finished.slice(0, runs.length - RUN_HISTORY).map((r) => r.id));
    if (drop.size) set((s) => ({ runs: Object.fromEntries(Object.entries(s.runs).filter(([id]) => !drop.has(id))) }));
  }

  // ---------- engine events ----------
  function handleEvent(runId: string, ev: RunEvent) {
    const run = get().runs[runId];
    if (!run || run.status !== "running") return;
    const caseId = run.caseId;
    switch (ev.event) {
      case "start": {
        const seed = { ...ev.seed, depth: ev.seed.depth ?? 0 };
        runFound.set(runId, { root: seed.id, ids: new Set() });
        mutateCase(caseId, (d) => {
          let next = applyBatch(d, [seed], []);
          if (run.kind === "investigate") {
            next = { ...next, entities: { ...next.entities, [seed.id]: { ...next.entities[seed.id], seed: true } } };
            if (!next.seedId) next = { ...next, seedId: seed.id };
            if (next.name === "Untitled case") next = { ...next, name: seed.value };
          }
          return next;
        });
        const sources: Record<string, RunSource> = {};
        for (const p of ev.plan) {
          const key = `${p.source_id}@${p.entity_id}`;
          sources[key] = { key, source_id: p.source_id, name: p.name, entity_id: p.entity_id, depth: p.depth, state: "queued" };
        }
        patchRun(runId, (r) => ({ ...r, entityId: seed.id, sources: { ...r.sources, ...sources } }));
        break;
      }
      case "source": {
        const key = `${ev.source_id}@${ev.entity_id}`;
        patchRun(runId, (r) => ({
          ...r,
          sources: {
            ...r.sources,
            [key]: { key, source_id: ev.source_id, name: ev.name, entity_id: ev.entity_id, depth: ev.depth, state: ev.state, count: ev.count, ms: ev.ms, error: ev.error },
          },
        }));
        if (ev.state !== "running" && ev.state !== "queued") {
          const verb =
            ev.state === "done"
              ? `${ev.name} returned ${ev.count ?? 0}`
              : ev.state === "empty"
                ? `${ev.name} found nothing`
                : ev.state === "limited"
                  ? `${ev.name} is rate limiting this machine`
                  : ev.state === "skipped"
                    ? `${ev.name} skipped`
                    : `${ev.name} failed${ev.error ? `: ${ev.error}` : ""}`;
          mutateCase(caseId, (d) => pushActivity(d, [act("source", verb, { state: ev.state, ms: ev.ms, count: ev.count, entityId: ev.entity_id })]));
        }
        break;
      }
      case "batch": {
        mutateCase(caseId, (d) => applyBatch(d, ev.entities, ev.edges));
        // A source that adds details to something already found sends it again, so count distinct
        // results, not batch entries, and leave out what was searched, as the engine's own total does.
        const tally = runFound.get(runId) ?? { root: run.entityId ?? "", ids: new Set<string>() };
        runFound.set(runId, tally);
        for (const e of ev.entities) if (e.id !== tally.root) tally.ids.add(e.id);
        patchRun(runId, (r) => ({ ...r, found: tally.ids.size }));
        break;
      }
      case "done": {
        runFound.delete(runId);
        patchRun(runId, (r) => ({ ...r, status: "done", endedAt: Date.now(), truncated: ev.truncated }));
        mutateCase(caseId, (d) =>
          pushActivity(d, [
            act("run", `Finished ${run.label}: ${plural(ev.entities, "result")}, ${plural(ev.findings, "finding")} from ${plural(ev.sources, "source")}${ev.truncated ? " (stopped at the result cap)" : ""}`, { ms: ev.ms }),
          ])
        );
        break;
      }
      case "error": {
        runFound.delete(runId);
        patchRun(runId, (r) => ({ ...r, status: "failed", endedAt: Date.now(), error: ev.message }));
        mutateCase(caseId, (d) => pushActivity(d, [act("system", ev.message, { state: "error" })]));
        get().toast(ev.message, "bad");
        break;
      }
    }
  }

  function startRun(kind: Run["kind"], label: string, path: "/investigate" | "/expand", body: Parameters<typeof openRun>[1], entityId?: string): string {
    const runId = localId("run");
    const caseId = get().doc.id;
    const run: Run = { id: runId, caseId, kind, label, entityId, startedAt: Date.now(), status: "running", sources: {}, found: 0 };
    set((s) => ({ runs: { ...s.runs, [runId]: run } }));
    trimRuns();
    mutateCase(caseId, (d) => pushActivity(d, [act(kind === "investigate" ? "run" : "expand", kind === "investigate" ? `Searched ${label}` : `Expanded ${label}`, { entityId })]));
    const handle = openRun(path, body, (ev) => handleEvent(runId, ev));
    controllers.set(runId, handle.cancel);
    void handle.finished.then((how) => {
      controllers.delete(runId);
      if (how === "cancelled") {
        patchRun(runId, (r) => (r.status === "running" ? { ...r, status: "cancelled", endedAt: Date.now() } : r));
      }
    });
    return runId;
  }

  function stopRun(runId: string, log: boolean) {
    const run = get().runs[runId];
    controllers.get(runId)?.();
    controllers.delete(runId);
    if (run?.status !== "running") return;
    patchRun(runId, (r) => ({ ...r, status: "cancelled", endedAt: Date.now() }));
    if (log) {
      const text = `Stopped ${run.kind === "investigate" ? "searching" : "expanding"} ${run.label} after ${run.found} ${run.found === 1 ? "result" : "results"}`;
      mutateCase(run.caseId, (d) => pushActivity(d, [act("system", text, { state: "skipped", entityId: run.entityId })]));
    }
  }

  /**
   * Make `doc` the open case. The swap happens before anything is awaited, so no run event
   * can land in the copy being left; that copy is written straight after, and later events
   * for it queue behind that write.
   */
  // Every switch of the open case bumps this. A case load that finishes after a newer switch was
  // asked for (a double click, or a click on another case while the first was loading) is dropped,
  // so a copy read before the case was last open can never replace what is open now.
  let openSeq = 0;

  function openDoc(doc: Case): Promise<void> {
    openSeq++;
    const leaving = get().doc;
    const pending = cancelSave();
    set((s) => ({ doc, selectedId: null, selectedPhoto: null, fitTick: s.fitTick + 1 }));
    writeLocal("lastCase", doc.id);
    return writeOut(leaving, pending);
  }

  function markOnline(h: Health): Promise<void> {
    set((s) => ({ backend: { ...s.backend, status: "online", version: h.version } }));
    return get().refreshSources();
  }

  /** Ask the shell for a fresh engine and wait for it. Under Tauri only; resolves whether it came up. */
  function restartEngine(): Promise<boolean> {
    if (!isTauri()) return Promise.resolve(false);
    restarting ??= (async () => {
      try {
        await restartBackend();
        const back = await waitForBackend(20000);
        if (back) await markOnline(back);
        return !!back;
      } catch {
        return false;
      } finally {
        restarting = null;
      }
    })();
    return restarting;
  }

  const onboarded = readLocalRaw(ONBOARDED_KEY) === ONBOARDED_VERSION;

  return {
    ready: false,
    index: [],
    doc: blankCase(localId("case")),
    view: "board",
    selectedId: null,
    selectedPhoto: null,
    inspector: { open: true, tab: "details" },
    railOpen: true,
    paletteOpen: false,
    settingsOpen: false,
    onboarding: { open: !onboarded, tour: false },
    backend: { status: "booting", sources: [] },
    runs: {},
    prefs: readLocal<Prefs>("prefs", DEFAULT_PREFS),
    toasts: [],
    fitTick: 0,

    async boot() {
      const index = await loadIndex();
      set({ index });
      const last = readLocalRaw("lastCase");
      if (last && index.some((m) => m.id === last)) {
        const doc: Case | undefined = await loadCase(last);
        if (doc) set((s) => ({ doc, fitTick: s.fitTick + 1 }));
      }
      set({ ready: true });

      // Backend lifecycle. If the backend dies on its own, bring it back (a few times, then leave
      // it to the user). Subscribed before waiting: the shell starts the sidecar before this page
      // loads, and an exit nobody is listening for yet is not delivered later.
      let restarts = 0;
      let healthySince: number | undefined;
      try {
        await onBackendExited(async () => {
          healthySince = undefined;
          set((s) => ({ backend: { ...s.backend, status: "offline" } }));
          if (restarts >= 3) {
            get().toast("The lookup engine keeps stopping. Restart Vantage to try again.", "bad");
            return;
          }
          restarts++;
          await new Promise((r) => window.setTimeout(r, 800 * restarts));
          await restartEngine();
        });
      } catch {
        /* without the event, the health poll and Retry still work */
      }

      const h = await waitForBackend();
      if (h) await markOnline(h);
      // it may have died before anyone was listening, and then nothing would ever restart it
      else if (!(await restartEngine())) set((s) => ({ backend: { ...s.backend, status: "offline" } }));

      let misses = 0;
      window.setInterval(async () => {
        if (restarting) return;
        const ok = await health();
        if (ok) {
          misses = 0;
          healthySince ??= Date.now();
          if (Date.now() - healthySince >= STABLE_MS) restarts = 0;
          if (get().backend.status !== "online") await markOnline(ok);
        } else {
          healthySince = undefined;
          if (++misses >= 2 && get().backend.status !== "offline") set((s) => ({ backend: { ...s.backend, status: "offline" } }));
        }
      }, 5000);
    },

    async retryBackend() {
      if (get().backend.status === "online") return;
      set((s) => ({ backend: { ...s.backend, status: "booting" } }));
      const h = await health();
      if (h) return markOnline(h);
      // under Tauri a silent engine may be gone rather than slow, so start a fresh one
      if (await restartEngine()) return;
      set((s) => ({ backend: { ...s.backend, status: "offline" } }));
      get().toast("The lookup engine still is not answering. Restart Vantage if this keeps happening.", "bad");
    },

    async refreshSources() {
      try {
        const sources = await fetchSources();
        set((s) => ({ backend: { ...s.backend, sources } }));
      } catch {
        /* keep the last list */
      }
    },

    newCase() {
      void openDoc(blankCase(localId("case")));
      set({ view: "board" });
    },

    async openCase(id) {
      if (get().doc.id === id) return;
      const mine = ++openSeq;
      const doc = await loadCase(id);
      // something newer was asked for while this loaded, or this case is open already and ahead of this copy
      if (mine !== openSeq || get().doc.id === id) return;
      if (!doc || deleted.has(id)) {
        get().toast("That case could not be opened. It may have been deleted.", "bad");
        set((s) => ({ index: s.index.filter((m) => m.id !== id) }));
        void saveIndex(get().index);
        return;
      }
      await openDoc(doc);
    },

    renameCase(id, name) {
      const clean = name.trim().slice(0, 80) || "Untitled case";
      mutateCase(id, (d) => ({ ...d, name: clean, updatedAt: Date.now() }));
      set((s) => ({ index: s.index.map((m) => (m.id === id ? { ...m, name: clean } : m)) }));
      void saveIndex(get().index);
    },

    async deleteCase(id) {
      deleted.add(id);
      // stopped quietly: logging the stop would schedule a save of the case being deleted
      for (const r of Object.values(get().runs)) if (r.caseId === id) stopRun(r.id, false);
      if (get().doc.id === id) cancelSave();
      await dbDeleteCase(id);
      set((s) => ({ index: s.index.filter((m) => m.id !== id) }));
      await saveIndex(get().index);
      if (get().doc.id === id) {
        const next = get().index[0];
        const doc = next ? await loadCase(next.id) : undefined;
        if (get().doc.id === id) await openDoc(doc ?? blankCase(localId("case")));
      }
    },

    async deleteAllCases() {
      const runs = Object.values(get().runs);
      for (const id of [...get().index.map((m) => m.id), get().doc.id, ...runs.map((r) => r.caseId)]) deleted.add(id);
      // stopped quietly: logging the stop would write into a case that is going
      for (const r of runs) stopRun(r.id, false);
      void openDoc(blankCase(localId("case")));
      window.clearTimeout(indexTimer);
      indexTimer = undefined;
      set({ index: [] });
      await clearCases();
    },

    flushSave() {
      const open = saveOpen();
      if (indexTimer === undefined) return open;
      // the list is due to be written as well; do it now too
      window.clearTimeout(indexTimer);
      indexTimer = undefined;
      return Promise.all([open, saveIndex(get().index)]).then(() => undefined);
    },

    async duplicateCase(id) {
      const src = id === get().doc.id ? get().doc : await loadCase(id);
      if (!src) return;
      const copy: Case = { ...structuredClone(src), id: localId("case"), name: `${src.name} copy`, createdAt: Date.now(), updatedAt: Date.now(), demo: undefined };
      await saveCase(copy);
      upsertMeta(copy);
      await openDoc(copy);
    },

    async importCase(text) {
      try {
        const doc = parseCaseFile(text, localId("case"));
        await saveCase(doc);
        upsertMeta(doc);
        await openDoc(doc);
        get().toast(`Imported ${doc.name}`, "good");
      } catch (e) {
        get().toast(e instanceof Error ? e.message : "That file could not be imported.", "bad");
      }
    },

    async openDemo() {
      const existing = get().index.find((m) => m.demo);
      if (existing) return get().openCase(existing.id);
      const { buildDemoCase } = await import("../demo/demoCase");
      const doc = buildDemoCase(localId("case"));
      await saveCase(doc);
      upsertMeta(doc);
      await openDoc(doc);
    },

    investigate(value, kind) {
      const v = value.trim();
      if (!v) return null;
      if (get().backend.status !== "online") {
        get().toast("The lookup engine is not running yet. Vantage retries every few seconds.", "bad");
        return null;
      }
      const resolved = resolveKind(kind, v);
      return startRun("investigate", v, "/investigate", { value: v, kind: resolved, depth: get().prefs.depth });
    },

    expand(id, sources) {
      const e = get().doc.entities[id];
      if (!e) return null;
      if (get().backend.status !== "online") {
        get().toast("The lookup engine is not running yet.", "bad");
        return null;
      }
      return startRun(
        "expand",
        e.label,
        "/expand",
        { entity: { id: e.id, type: e.type, value: e.value, label: e.label, depth: e.depth ?? 0 }, depth: 1, sources },
        e.id
      );
    },

    cancelRun(runId) {
      stopRun(runId, true);
    },

    cancelAll() {
      for (const r of Object.values(get().runs)) if (r.status === "running") get().cancelRun(r.id);
    },

    select(id) {
      set((s) => ({ selectedId: id, selectedPhoto: null, inspector: id ? { ...s.inspector, open: true } : s.inspector }));
    },

    selectPhoto(id) {
      set((s) => ({ selectedPhoto: id, selectedId: null, inspector: id ? { ...s.inspector, open: true, tab: "details" } : s.inspector }));
    },

    setView(view) {
      set({ view });
    },

    setPositions(updates, caseId = get().doc.id) {
      if (!Object.keys(updates).length) return;
      mutateCase(caseId, (d) => ({ ...d, positions: { ...d.positions, ...updates } }));
    },

    resetLayout() {
      mutateActive((d) => ({ ...d, positions: {} }));
      set((s) => ({ fitTick: s.fitTick + 1 }));
    },

    addNote(x, y, text = "", caseId = get().doc.id) {
      const id = localId("note");
      mutateCase(caseId, (d) => pushActivity({ ...d, notes: { ...d.notes, [id]: { id, text, x, y, createdAt: Date.now() } }, updatedAt: Date.now() }, [act("note", "Added a note")]));
      return id;
    },

    updateNote(id, patch, caseId = get().doc.id) {
      mutateCase(caseId, (d) => (d.notes[id] ? { ...d, notes: { ...d.notes, [id]: { ...d.notes[id], ...patch } }, updatedAt: Date.now() } : d));
    },

    removeNote(id, caseId = get().doc.id) {
      mutateCase(caseId, (d) => {
        const notes = { ...d.notes };
        delete notes[id];
        return { ...d, notes, updatedAt: Date.now() };
      });
    },

    addImage(img, location, caseId = get().doc.id) {
      const id = localId("img");
      mutateCase(caseId, (d) => {
        let next: Case = { ...d, images: { ...d.images, [id]: { ...img, id, createdAt: Date.now(), locationId: location?.id } } };
        if (location) next = applyBatch(next, [location], []);
        return pushActivity(next, [act("image", location ? `Added ${img.name} and pinned its GPS position` : `Added ${img.name}`, { entityId: location?.id })]);
      });
      return id;
    },

    removeImage(id, caseId = get().doc.id) {
      mutateCase(caseId, (d) => {
        const images = { ...d.images };
        delete images[id];
        return { ...d, images, updatedAt: Date.now() };
      });
      if (get().selectedPhoto === id && get().doc.id === caseId) set({ selectedPhoto: null });
    },

    updateImage(id, patch, caseId = get().doc.id, touch = true) {
      mutateCase(caseId, (d) => (d.images[id] ? { ...d, images: { ...d.images, [id]: { ...d.images[id], ...patch } }, updatedAt: touch ? Date.now() : d.updatedAt } : d));
    },

    addEntity(type, value, opts = {}) {
      const id = entityId(type, value);
      const e: Entity = { id, type, value: value.trim(), label: opts.label?.trim() || value.trim(), source: "Added by hand", confidence: "unverified", method: "added by hand", depth: 0 };
      mutateActive((d) => {
        let next = applyBatch(d, [e], []);
        if (opts.linkTo && next.entities[opts.linkTo] && opts.linkTo !== id) next = withLink(next, opts.linkTo, id, "linked by hand");
        if (opts.x != null && opts.y != null) next = { ...next, positions: { ...next.positions, [id]: { x: opts.x, y: opts.y } } };
        return pushActivity(next, [act("manual", `Added ${e.label} by hand`, { entityId: id })]);
      });
      return id;
    },

    removeEntities(ids) {
      if (!ids.length) return;
      mutateActive((d) => removeEntities(d, ids));
      if (get().selectedId && ids.includes(get().selectedId!)) set({ selectedId: null });
    },

    restoreEntities(snap) {
      mutateCase(snap.caseId, (d) => {
        // applyBatch keeps engine links only; hand-drawn ones go back as they were
        const engine = snap.edges.filter((ed) => !isManual(ed));
        const hand = snap.edges.filter((ed) => isManual(ed));
        let next = applyBatch(d, snap.entities, engine);
        const edges = { ...next.edges };
        for (const ed of hand) if (next.entities[ed.source] && next.entities[ed.target] && !edges[ed.id] && !linkBetween(next, ed.source, ed.target)) edges[ed.id] = ed;
        next = {
          ...next,
          edges,
          positions: { ...snap.positions, ...next.positions },
          pinned: Array.from(new Set([...next.pinned, ...snap.pinned])),
          seedId: next.seedId ?? snap.seedId,
        };
        return restoreMarks(next, snap.marks);
      });
    },

    togglePin(id) {
      mutateActive((d) => ({ ...d, pinned: d.pinned.includes(id) ? d.pinned.filter((p) => p !== id) : [...d.pinned, id] }));
    },

    addTag(ids, tag) {
      const t = cleanTag(tag);
      if (!t || !ids.length) return;
      mutateActive((d) => withTags(d, ids, [t]));
    },

    removeTag(ids, tag) {
      if (!ids.length) return;
      mutateActive((d) => withTags(d, ids, [], [tag]));
    },

    setTarget(ids, on) {
      if (!ids.length) return;
      mutateActive((d) => {
        const next = withTargets(d, ids, on);
        if (next === d) return d;
        const one = ids.length === 1 ? d.entities[ids[0]]?.label : undefined;
        const text = on ? `Marked ${one ?? plural(ids.length, "result")} as a target` : `${one ?? plural(ids.length, "result")} no longer marked as a target`;
        return pushActivity(next, [act("manual", text, { entityId: ids.length === 1 ? ids[0] : undefined })]);
      });
    },

    hideOnBoard(ids) {
      if (!ids.length) return;
      mutateActive((d) => withHidden(d, ids, true));
      if (get().selectedId && ids.includes(get().selectedId!) && get().view === "board") set({ selectedId: null });
    },

    showOnBoard(ids) {
      mutateActive((d) => (ids === "all" ? (d.hidden?.length ? { ...d, hidden: [], updatedAt: Date.now() } : d) : withHidden(d, ids, false)));
    },

    addLink(source, target, label) {
      const d = get().doc;
      if (source === target || !d.entities[source] || !d.entities[target]) return null;
      const existing = linkBetween(d, source, target);
      if (existing && !isManual(existing)) return null;
      const id = existing?.id ?? manualEdgeId(source, target);
      mutateActive((doc) => {
        const next = withLink(doc, source, target, label);
        if (next === doc || existing) return next;
        return pushActivity(next, [act("manual", `Linked ${doc.entities[source].label} and ${doc.entities[target].label} by hand`, { entityId: source })]);
      });
      return id;
    },

    renameLink(id, label) {
      mutateActive((d) => {
        const ed = d.edges[id];
        return ed ? withLink(d, ed.source, ed.target, label) : d;
      });
    },

    removeLink(id) {
      const ed = get().doc.edges[id];
      if (!ed) return null;
      mutateActive((d) => withoutLink(d, id));
      return ed;
    },

    addFound(entities, edges, opts) {
      const caseId = opts.caseId ?? get().doc.id;
      mutateCase(caseId, (d) => {
        let next = applyBatch(d, entities, edges);
        if (opts.positions) {
          const free = Object.fromEntries(Object.entries(opts.positions).filter(([id]) => !d.positions[id]));
          if (Object.keys(free).length) next = { ...next, positions: { ...next.positions, ...free } };
        }
        if (opts.activity) next = pushActivity(next, [act("manual", opts.activity, { entityId: opts.entityId })]);
        return next;
      });
    },

    setInspector(p) {
      set((s) => ({ inspector: { ...s.inspector, ...p } }));
    },

    toggleRail() {
      set((s) => ({ railOpen: !s.railOpen }));
    },

    setPalette(open) {
      set({ paletteOpen: open });
    },

    setSettings(open) {
      // settings take the whole stage; the palette closes rather than float over them
      set(open ? { settingsOpen: true, paletteOpen: false } : { settingsOpen: false });
    },

    toast(text, tone = "neutral", action) {
      const id = localId("t");
      set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, tone, action }] }));
      window.setTimeout(() => get().dismissToast(id), tone === "bad" ? 7000 : 4200);
    },

    dismissToast(id) {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },

    finishOnboarding(startTour) {
      writeLocal(ONBOARDED_KEY, ONBOARDED_VERSION);
      set({ onboarding: { open: false, tour: startTour } });
    },

    endTour() {
      set((s) => ({ onboarding: { ...s.onboarding, tour: false } }));
    },

    replayOnboarding() {
      set({ onboarding: { open: true, tour: false }, settingsOpen: false });
    },

    setPrefs(p) {
      set((s) => {
        const prefs = { ...s.prefs, ...p };
        writeLocal("prefs", prefs);
        return { prefs };
      });
    },
  };
});

// the most a close waits for the open case to be written; a stuck disk must not keep the window open
const CLOSE_FLUSH_MS = 3000;

/**
 * Write the open case, and let writes already queued for other cases land, before the window
 * goes. Never throws, and never holds the window for long.
 */
export function flushBeforeClose(): Promise<void> {
  const flushed = Promise.all([useApp.getState().flushSave(), settled()]).then(
    () => undefined,
    () => undefined
  );
  return Promise.race([flushed, new Promise<void>((r) => window.setTimeout(r, CLOSE_FLUSH_MS))]);
}

// ---------- selectors ----------
export const useDoc = () => useApp((s) => s.doc);
export const useSelected = () => useApp((s) => (s.selectedId ? s.doc.entities[s.selectedId] ?? null : null));

export function activeRuns(runs: Record<string, Run>, caseId: string): Run[] {
  return Object.values(runs)
    .filter((r) => r.caseId === caseId)
    .sort((a, b) => b.startedAt - a.startedAt);
}
