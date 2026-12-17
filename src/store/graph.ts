import { create } from "zustand";
import type { Edge, Entity, EntityType, InputKind, RunStatus } from "../engine/types";
import { detectKind } from "../lib/entityStyle";
import {
  countFindings,
  expandEntity as mockExpand,
  runInvestigation as mockRun,
} from "../engine/mockTransforms";
import { readExif } from "../engine/exif";
import { checkBackend, expandEntityApi, streamInvestigation, waitForBackend } from "../engine/api";

export type Screen =
  | "dashboard"
  | "investigation"
  | "email"
  | "username"
  | "phone"
  | "ip"
  | "domain"
  | "image"
  | "settings";

interface GraphState {
  screen: Screen;
  query: string;
  kind: InputKind;
  status: RunStatus;
  entities: Entity[];
  edges: Edge[];
  sourcesQueried: number;
  selectedId: string | null;
  view: "graph" | "table";
  backendOnline: boolean | null;

  setScreen: (s: Screen) => void;
  setQuery: (q: string) => void;
  setKind: (k: InputKind) => void;
  setView: (v: "graph" | "table") => void;
  select: (id: string | null) => void;
  pingBackend: () => Promise<void>;
  watchBackend: () => void;
  run: () => Promise<void>;
  search: (value: string, kind: InputKind) => Promise<void>;
  runImage: (file: File) => Promise<void>;
  expand: (id: string) => Promise<void>;
  reset: () => void;
}

function kindToEntity(kind: InputKind, value: string): EntityType {
  if (kind === "auto") return detectKind(value);
  return kind as EntityType;
}

export const useGraph = create<GraphState>((set, get) => ({
  screen: "dashboard",
  query: "",
  kind: "auto",
  status: "idle",
  entities: [],
  edges: [],
  sourcesQueried: 0,
  selectedId: null,
  view: "graph",
  backendOnline: null,

  setScreen: (s) => set({ screen: s }),
  setQuery: (q) => set({ query: q }),
  setKind: (k) => set({ kind: k }),
  setView: (v) => set({ view: v }),
  select: (id) => set({ selectedId: id }),

  pingBackend: async () => {
    set({ backendOnline: await checkBackend() });
  },

  // Poll on startup until the bundled sidecar answers, then keep a slow
  // heartbeat so the status reflects reality if the backend drops.
  watchBackend: () => {
    let stopped = false;
    const loop = async () => {
      const online = await waitForBackend(12, 900);
      if (stopped) return;
      set({ backendOnline: online });
      // slow re-check every 20s
      setTimeout(async () => {
        if (stopped) return;
        set({ backendOnline: await checkBackend() });
        loop();
      }, 20000);
    };
    loop();
    void stopped;
  },

  search: async (value, kind) => {
    set({ query: value, kind });
    await get().run();
  },

  run: async () => {
    const { query, kind } = get();
    const value = query.trim();
    if (!value) return;
    set({
      status: "running",
      entities: [],
      edges: [],
      sourcesQueried: 0,
      selectedId: null,
    });

    // Cold-start tolerant: if the first probe misses, wait for the sidecar
    // instead of dropping to mock data on the user's first query.
    let online = await checkBackend();
    if (!online) online = await waitForBackend(4, 800);
    set({ backendOnline: online });

    if (online) {
      streamInvestigation(value, kind, {
        onSeed: (seed) => set({ entities: [seed], selectedId: "seed" }),
        onBatch: (ents, edges, sq) =>
          set((s) => ({
            entities: [...s.entities, ...ents],
            edges: [...s.edges, ...edges],
            sourcesQueried: sq,
          })),
        onDone: () => set({ status: "complete" }),
        onError: () =>
          set((s) => (s.status === "running" ? { status: "complete" } : {})),
      });
      return;
    }

    // backend down -> mock fallback
    try {
      const et = kindToEntity(kind, value);
      const res = await mockRun(value, et, (sources) => set({ sourcesQueried: sources }));
      set({
        entities: res.entities,
        edges: res.edges,
        sourcesQueried: res.sources.length,
        status: "complete",
        selectedId: "seed",
      });
    } catch {
      set({ status: "error" });
    }
  },

  runImage: async (file) => {
    set({ status: "running", entities: [], edges: [], sourcesQueried: 0, selectedId: null });
    const exif = await readExif(file);
    const entities: Entity[] = [];
    const edges: Edge[] = [];
    const seed: Entity = {
      id: "seed",
      type: "seed",
      label: file.name,
      value: file.name,
      source: "EXIF",
      seed: true,
      props: {
        size: `${(file.size / 1024).toFixed(0)} KB`,
        type: file.type || "image",
      },
    };
    entities.push(seed);

    if (exif.make || exif.model) {
      entities.push({
        id: "cam",
        type: "org",
        label: [exif.make, exif.model].filter(Boolean).join(" ") || "Camera",
        value: [exif.make, exif.model].filter(Boolean).join(" "),
        source: "EXIF",
        props: { make: exif.make ?? "—", model: exif.model ?? "—" },
      });
      edges.push({ id: "e_cam", source: "seed", target: "cam", label: "captured with" });
    }

    if (exif.dateTime) {
      seed.findings = [
        { label: "Capture time", value: exif.dateTime, severity: "medium", source: "EXIF" },
      ];
    }

    let sources = 1;
    if (exif.lat !== undefined && exif.lon !== undefined) {
      sources = 2;
      const coord = `${exif.lat},${exif.lon}`;
      entities.push({
        id: "loc",
        type: "location",
        label: coord,
        value: coord,
        source: "EXIF GPS",
        props: {
          latitude: String(exif.lat),
          longitude: String(exif.lon),
          precision: "GPS exact",
        },
        findings: [
          { label: "Exact GPS coordinates", value: coord, severity: "high", source: "EXIF GPS" },
        ],
      });
      edges.push({ id: "e_loc", source: "seed", target: "loc", label: "geotagged" });
    } else {
      seed.props = { ...seed.props, gps: "none embedded" };
    }

    set({
      entities,
      edges,
      sourcesQueried: sources,
      status: "complete",
      selectedId: exif.lat !== undefined ? "loc" : "seed",
    });
  },

  expand: async (id) => {
    const { entities, edges, backendOnline } = get();
    const target = entities.find((e) => e.id === id);
    if (!target) return;
    let res;
    try {
      res = backendOnline === false ? await mockExpand(target) : await expandEntityApi(target);
    } catch {
      res = await mockExpand(target);
    }
    const existing = new Set(entities.map((e) => e.id));
    const newEnts = res.entities.filter((e) => !existing.has(e.id));
    set({
      entities: [...entities, ...newEnts],
      edges: [...edges, ...res.edges],
    });
  },

  reset: () =>
    set({
      status: "idle",
      entities: [],
      edges: [],
      sourcesQueried: 0,
      selectedId: null,
      query: "",
    }),
}));

export const selectFindingCount = (s: GraphState) => countFindings(s.entities);
export const selectEntityCount = (s: GraphState) =>
  s.entities.filter((e) => e.type !== "seed").length;
