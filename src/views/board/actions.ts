// What the board can do to the case. Shared by the context menus, the floating
// action bar and the keyboard so all three behave the same way.

import {
  ArrowSquareOut,
  ArrowsClockwise,
  Copy,
  CornersOut,
  Crosshair,
  CurrencyBtc,
  GithubLogo,
  Globe,
  HardDrives,
  MagnifyingGlass,
  MapPin,
  NotePencil,
  Plus,
  PushPin,
  PushPinSlash,
  ShareNetwork,
  ShieldCheck,
  Trash,
} from "@phosphor-icons/react";
import type { Entity, ImageItem, NoteItem } from "../../engine/types";
import { canPivot } from "../../lib/entity";
import { openExternal } from "../../lib/pivot";
import { useApp, type RemovedSnapshot } from "../../store/app";
import { confirmAsk } from "../../ui/ask";
import type { MenuEntry } from "../../ui/overlays";

export interface WebSearch {
  label: string;
  url: string;
  icon: typeof Globe;
}

const q = encodeURIComponent;

/** Exact-match web searches plus the one lookup page that matters most for this kind of thing. */
export function webSearches(e: Entity): WebSearch[] {
  const v = (e.type === "person" || e.type === "org" ? e.label : e.value).trim();
  const handle = e.type === "account" ? (e.props?.username ?? e.label) : v.replace(/^@/, "");
  const term = e.type === "username" || e.type === "account" ? handle : v;
  const out: WebSearch[] = [
    { label: "Google, exact match", url: `https://www.google.com/search?q=${q(`"${term}"`)}`, icon: MagnifyingGlass },
    { label: "DuckDuckGo", url: `https://duckduckgo.com/?q=${q(`"${term}"`)}`, icon: MagnifyingGlass },
  ];
  switch (e.type) {
    case "username":
    case "account":
      out.push({ label: "Mentions on GitHub", url: `https://www.google.com/search?q=${q(`site:github.com "${handle}"`)}`, icon: GithubLogo });
      break;
    case "domain":
      out.push({ label: "Certificates on crt.sh", url: `https://crt.sh/?q=${q(v)}`, icon: ShieldCheck });
      break;
    case "ip":
      out.push({ label: "Shodan", url: `https://www.shodan.io/host/${q(v)}`, icon: HardDrives });
      break;
    case "crypto":
    case "wallet":
      out.push(
        /^0x[a-fA-F0-9]{40}$/.test(v)
          ? { label: "Etherscan", url: `https://etherscan.io/address/${q(v)}`, icon: CurrencyBtc }
          : { label: "mempool.space", url: `https://mempool.space/address/${q(v)}`, icon: CurrencyBtc }
      );
      break;
    case "location": {
      const ll = e.geo ? `${e.geo.lat},${e.geo.lon}` : v;
      out.push({ label: "Google Maps", url: `https://www.google.com/maps/search/?api=1&query=${q(ll)}`, icon: MapPin });
      break;
    }
  }
  return out;
}

export async function copyText(text: string, what = "Copied") {
  try {
    await navigator.clipboard.writeText(text);
    useApp.getState().toast(what, "good");
  } catch {
    useApp.getState().toast("The clipboard is not available right now.", "bad");
  }
}

export async function openLink(url: string) {
  const ok = await openExternal(url);
  if (!ok) useApp.getState().toast("Vantage could not open that link. Copy it and paste it into your browser instead.", "bad");
}

function snapshot(ids: string[]): RemovedSnapshot {
  const d = useApp.getState().doc;
  const drop = new Set(ids);
  const positions: RemovedSnapshot["positions"] = {};
  for (const id of ids) if (d.positions[id]) positions[id] = d.positions[id];
  return {
    caseId: d.id,
    entities: ids.map((id) => d.entities[id]).filter(Boolean),
    edges: Object.values(d.edges).filter((ed) => drop.has(ed.source) || drop.has(ed.target)),
    positions,
    pinned: d.pinned.filter((p) => drop.has(p)),
    seedId: d.seedId && drop.has(d.seedId) ? d.seedId : undefined,
  };
}

/**
 * Remove entities, notes and photos from the case, with an undo toast.
 * Asks first when more than one thing goes.
 */
export async function removeFromCase(ids: string[]): Promise<boolean> {
  const s = useApp.getState();
  const d = s.doc;
  const ents = ids.filter((id) => d.entities[id]);
  const notes: NoteItem[] = ids.map((id) => d.notes[id]).filter(Boolean);
  const images: ImageItem[] = ids.map((id) => d.images[id]).filter(Boolean);
  const total = ents.length + notes.length + images.length;
  if (!total) return false;
  if (total > 1) {
    const ok = await confirmAsk({
      title: `Remove ${total} items from this case?`,
      body: "Their links go with them. You can undo this from the message that follows.",
      confirmLabel: `Remove ${total}`,
      danger: true,
    });
    if (!ok) return false;
    // what was counted and confirmed belongs to the case that was open when the question was asked
    if (useApp.getState().doc.id !== d.id) return false;
  }
  // undo puts everything back here, even if another case is open by the time it is clicked
  const caseId = d.id;
  const snap = snapshot(ents);
  // the case may be closed when undo comes, and a closed case cannot be looked at then
  const locations = new Map<string, Entity>();
  for (const img of images) if (img.locationId && d.entities[img.locationId]) locations.set(img.locationId, d.entities[img.locationId]);
  s.removeEntities(ents);
  for (const n of notes) s.removeNote(n.id, caseId);
  for (const img of images) s.removeImage(img.id, caseId);
  const name = total === 1 ? (snap.entities[0]?.label ?? (notes.length ? "Note" : (images[0]?.name ?? "Item"))) : `${total} items`;
  s.toast(`Removed ${name}`, "neutral", {
    label: "Undo",
    run: () => {
      const st = useApp.getState();
      if (snap.entities.length) st.restoreEntities(snap);
      for (const n of notes) {
        const id = st.addNote(n.x, n.y, n.text, caseId);
        if (n.w) st.updateNote(id, { w: n.w }, caseId);
      }
      for (const img of images) {
        // while the case is open, link the photo only to a location it still has (the restore
        // above may just have put it back); for a closed one, go by what it had at removal
        const open = useApp.getState().doc;
        const loc = !img.locationId ? undefined : open.id === caseId ? open.entities[img.locationId] : locations.get(img.locationId);
        st.addImage({ name: img.name, thumb: img.thumb, x: img.x, y: img.y, exif: img.exif }, loc, caseId);
      }
    },
  });
  return true;
}

export interface NodeMenuCtx {
  focus: (id: string) => void;
}

export function entityMenu(e: Entity, ctx: NodeMenuCtx): MenuEntry[] {
  const s = useApp.getState();
  const online = s.backend.status === "online";
  const pivot = canPivot(e);
  const pinned = s.doc.pinned.includes(e.id);
  const sources = s.backend.sources.filter((src) => src.enabled && src.accepts.includes(e.type));

  const items: MenuEntry[] = [
    {
      label: "Expand with every source",
      icon: ShareNetwork,
      hint: "E",
      disabled: !pivot || !online,
      detail: !pivot ? "not searchable" : !online ? "offline" : undefined,
      onSelect: () => useApp.getState().expand(e.id),
    },
  ];
  if (pivot && sources.length) {
    items.push({ section: "Expand with…" });
    for (const src of sources.slice(0, 9)) {
      items.push({ label: src.name, detail: src.network ? undefined : "on this machine", disabled: !online, onSelect: () => useApp.getState().expand(e.id, [src.id]) });
    }
    if (sources.length > 9) items.push({ label: `${sources.length - 9} more in the inspector`, disabled: true });
  }
  items.push("sep");
  if (e.url) items.push({ label: "Open link", icon: ArrowSquareOut, onSelect: () => void openLink(e.url!) });
  items.push({ label: "Copy value", icon: Copy, hint: "Ctrl C", onSelect: () => void copyText(e.value, "Copied to the clipboard") });
  items.push({ section: "Search the web" });
  for (const w of webSearches(e)) items.push({ label: w.label, icon: w.icon, onSelect: () => void openLink(w.url) });
  items.push("sep");
  items.push({ label: pinned ? "Unpin" : "Pin", icon: pinned ? PushPinSlash : PushPin, onSelect: () => useApp.getState().togglePin(e.id) });
  items.push({ label: "Focus on this", icon: Crosshair, onSelect: () => ctx.focus(e.id) });
  items.push("sep");
  items.push({ label: "Remove from case", icon: Trash, hint: "Del", danger: true, onSelect: () => void removeFromCase([e.id]) });
  return items;
}

export function paneMenu(ctx: { addNote: () => void; addEntity: () => void; fit: () => void; reset: () => void; empty: boolean }): MenuEntry[] {
  return [
    { label: "Add a note here", icon: NotePencil, hint: "N", onSelect: ctx.addNote },
    { label: "Add an entity here", icon: Plus, onSelect: ctx.addEntity },
    "sep",
    { label: "Fit to screen", icon: CornersOut, hint: "F", disabled: ctx.empty, onSelect: ctx.fit },
    { label: "Tidy the layout", icon: ArrowsClockwise, disabled: ctx.empty, onSelect: ctx.reset },
  ];
}

export function noteMenu(note: NoteItem): MenuEntry[] {
  return [
    { label: "Copy text", icon: Copy, disabled: !note.text.trim(), onSelect: () => void copyText(note.text, "Note copied") },
    "sep",
    { label: "Delete note", icon: Trash, danger: true, onSelect: () => void removeFromCase([note.id]) },
  ];
}

export function imageMenu(img: ImageItem, ctx: { showLocation: (id: string) => void }): MenuEntry[] {
  const out: MenuEntry[] = [];
  if (img.locationId) out.push({ label: "Show the photo location", icon: MapPin, onSelect: () => ctx.showLocation(img.locationId!) });
  out.push({
    label: "Copy camera details",
    icon: Copy,
    disabled: !img.exif || !Object.keys(img.exif).length,
    onSelect: () =>
      void copyText(
        Object.entries(img.exif ?? {})
          .map(([k, v]) => `${k}: ${v}`)
          .join("\n"),
        "Camera details copied"
      ),
  });
  out.push("sep");
  out.push({ label: "Remove photo", icon: Trash, danger: true, onSelect: () => void removeFromCase([img.id]) });
  return out;
}

export function selectionMenu(ids: string[], ctx: { expandMany: (ids: string[]) => void }): MenuEntry[] {
  const s = useApp.getState();
  const ents = ids.map((id) => s.doc.entities[id]).filter(Boolean);
  const pivots = ents.filter(canPivot);
  const online = s.backend.status === "online";
  return [
    {
      label: pivots.length ? `Expand ${pivots.length} with every source` : "Nothing here can be expanded",
      icon: ShareNetwork,
      disabled: !pivots.length || !online,
      onSelect: () => ctx.expandMany(pivots.map((e) => e.id)),
    },
    {
      label: `Pin ${ents.length}`,
      icon: PushPin,
      disabled: !ents.length,
      onSelect: () => {
        const st = useApp.getState();
        for (const e of ents) if (!st.doc.pinned.includes(e.id)) useApp.getState().togglePin(e.id);
      },
    },
    { label: "Copy values", icon: Copy, disabled: !ents.length, onSelect: () => void copyText(ents.map((e) => e.value).join("\n"), `Copied ${ents.length} values`) },
    "sep",
    { label: `Remove ${ids.length} items`, icon: Trash, danger: true, onSelect: () => void removeFromCase(ids) },
  ];
}
