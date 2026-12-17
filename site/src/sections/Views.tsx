// Five views of one case: the product itself, one view at a time, switched by
// tabs or by the same number keys as the app. The Board tab also plays a
// recording of a run.

import { useEffect, useRef, useState } from "react";
import { Clock, GlobeHemisphereWest, Graph, IdentificationCard, Table } from "@phosphor-icons/react";
import { SHOTS, VIDEO, shotUrl, type ShotName } from "../data/shots";
import { useSectionKeys } from "../lib/keys";
import { saveData, useInView, useMedia, useReducedMotion } from "../lib/motion";
import { setState, useStore, type ViewId } from "../lib/store";
import { Shot } from "../ui/Figure";
import { Kbd } from "../ui/Kbd";
import { Segmented } from "../ui/Segmented";

type BoardMode = "run" | "close" | "far";
type Layer = "run" | ShotName;

const VIEWS: { id: ViewId; name: string; icon: typeof Graph; text: string; shot?: ShotName }[] = [
  {
    id: "board",
    name: "Board",
    icon: Graph,
    text: "Results burst out of whatever found them. Zoom out and cards turn into tiles, so a big case stays readable. Pin what matters, leave notes beside it, and undo a removal if you change your mind.",
  },
  {
    id: "profile",
    name: "Profile",
    icon: IdentificationCard,
    shot: "profile",
    text: "A dossier written from the results: who this seems to be, where they seem to be based, how sure each part is, and what to check next.",
  },
  {
    id: "globe",
    name: "Globe",
    icon: GlobeHemisphereWest,
    shot: "globe",
    text: "Every place in the case on a dot-matrix earth: exact points from photos, cities from profiles and IP addresses, joined where the case links them.",
  },
  {
    id: "timeline",
    name: "Timeline",
    icon: Clock,
    shot: "timeline",
    text: "Sign-ups, breaches, domain registrations and photo dates on one line, so the order of events is plain.",
  },
  {
    id: "table",
    name: "Table",
    icon: Table,
    shot: "table",
    text: "Every result as a row. Filter by text, by confidence or to results with findings, and export it as CSV.",
  },
];

const BOARD_LAYER: Record<BoardMode, Layer> = { run: "run", close: "board-cards", far: "board-far" };

function RunVideo({ active }: { active: boolean }) {
  const video = useRef<HTMLVideoElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const visible = useInView(frame, 0.5);
  const reduced = useReducedMotion();
  const [auto] = useState(() => !saveData());
  const [paused, setPaused] = useState(false);
  const [started, setStarted] = useState(false);
  const allowed = auto && !reduced;
  const play = active && visible && !paused && (allowed || started);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (play) void v.play().catch(() => setPaused(true));
    else v.pause();
  }, [play]);

  const asked = !allowed && !started;
  return (
    <div className="vw-video" ref={frame}>
      <video ref={video} muted playsInline loop preload="none" poster={VIDEO.poster} aria-label={VIDEO.label} width={1440} height={900}>
        <source src={VIDEO.webm} type="video/webm" />
        <source src={VIDEO.mp4} type="video/mp4" />
      </video>
      {asked ? (
        <button type="button" className="btn btn-secondary vw-play" onClick={() => setStarted(true)} tabIndex={active ? 0 : -1}>
          Play the run
        </button>
      ) : (
        <button type="button" className="vw-pause" onClick={() => setPaused((p) => !p)} tabIndex={active ? 0 : -1}>
          {paused ? "Play" : "Pause"}
        </button>
      )}
    </div>
  );
}

function ShotLayer({ name, phone, onOpen, active }: { name: ShotName; phone: boolean; onOpen: (n: ShotName) => void; active: boolean }) {
  const shot = SHOTS[name];
  if (!phone) return <Shot name={name} width="min(100vw - 64px, 1320px)" />;
  return (
    <button type="button" className="vw-open" onClick={() => onOpen(name)} tabIndex={active ? 0 : -1} aria-label={`${shot.alt} Open it at full size.`}>
      <Shot name={name} width="100vw - 40px" crop={shot.mobile} />
    </button>
  );
}

function Zoom({ name, onClose }: { name: ShotName | null; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (name && !d.open) d.showModal();
    if (!name && d.open) d.close();
  }, [name]);
  return (
    <dialog ref={dialog} className="vw-zoom" onClose={onClose} aria-label={name ? SHOTS[name].alt : undefined}>
      <div className="vw-zoom-bar">
        <span className="small">{name ? SHOTS[name].caption : ""}</span>
        <button type="button" className="btn btn-secondary vw-zoom-close" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="vw-zoom-scroll">{name && <img src={shotUrl(name, 2880)} width={1440} height={900} alt={SHOTS[name].alt} />}</div>
    </dialog>
  );
}

export function Views() {
  const view = useStore((s) => s.view);
  const [mode, setMode] = useState<BoardMode>("run");
  const [seen, setSeen] = useState<Set<Layer>>(() => new Set<Layer>(["run"]));
  const [zoom, setZoom] = useState<ShotName | null>(null);
  const [said, setSaid] = useState("");
  const section = useRef<HTMLElement>(null);
  const phone = useMedia("(max-width: 639px)");
  const current = VIEWS.find((v) => v.id === view)!;
  const layer: Layer = view === "board" ? BOARD_LAYER[mode] : current.shot!;

  useEffect(() => {
    setSeen((s) => (s.has(layer) ? s : new Set(s).add(layer)));
  }, [layer]);

  useSectionKeys(section, 0.3, (e) => {
    const i = Number(e.key) - 1;
    if (i >= 0 && i < VIEWS.length) {
      setState({ view: VIEWS[i].id });
      setSaid(`${VIEWS[i].name} view`);
    }
  });

  const caption = layer === "run" ? VIDEO.caption : SHOTS[layer].caption;

  return (
    <section className="sec" id="views" aria-labelledby="views-title" ref={section}>
      <div className="wrap">
        <div className="vw-head">
          <div className="sec-head">
            <h2 className="h2" id="views-title">
              Five views of one case
            </h2>
            <p className="lead">
              Board, Profile, Globe, Timeline and Table all read the same results, so a pin on the globe and a row in the table are the same thing. Press 1 to 5 to switch, here as in
              the app.
            </p>
          </div>
          <Segmented
            role="tablist"
            label="Views"
            className="vw-tabs"
            value={view}
            onChange={(v) => setState({ view: v })}
            options={VIEWS.map((v, i) => ({
              value: v.id,
              id: `tab-${v.id}`,
              controls: "views-panel",
              label: (
                <>
                  <v.icon size={16} aria-hidden />
                  <span>{v.name}</span>
                  <Kbd className="vw-key">{i + 1}</Kbd>
                </>
              ),
              name: v.name,
            }))}
          />
        </div>

        <div className="vw-frame" id="views-panel" role="tabpanel" aria-labelledby={`tab-${view}`} data-video={layer === "run" || undefined}>
          {[...seen].map((l) => (
            <div key={l} className="vw-layer" data-on={l === layer || undefined} aria-hidden={l !== layer || undefined}>
              {l === "run" ? <RunVideo active={l === layer} /> : <ShotLayer name={l} phone={phone} onOpen={setZoom} active={l === layer} />}
            </div>
          ))}
        </div>

        <div className="vw-under">
          <div className="vw-desc">
            {view === "board" && (
              <Segmented
                role="radiogroup"
                label="What the Board tab shows"
                size="sm"
                className="vw-modes"
                value={mode}
                onChange={setMode}
                options={[
                  { value: "run", label: "The run" },
                  { value: "close", label: "Up close" },
                  { value: "far", label: "Zoomed out" },
                ]}
              />
            )}
            <p>{current.text}</p>
          </div>
          <p className="small vw-cap">{caption}</p>
        </div>
      </div>
      <Zoom name={zoom} onClose={() => setZoom(null)} />
      <span className="sr-only" aria-live="polite">
        {said}
      </span>
    </section>
  );
}


