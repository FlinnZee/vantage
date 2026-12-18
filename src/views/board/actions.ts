// What the board can do to the case. Shared by the context menus, the floating
// action bar and the keyboard so all three behave the same way.

import {
  ArrowSquareOut,
  ArrowsClockwise,
  Copy,
  CornersOut,
  Crosshair,
  CurrencyBtc,
  Eraser,
  Eye,
  EyeSlash,
  GithubLogo,
  Globe,
  HardDrives,
  ImageSquare,
  Info,
  LineSegment,
  MagnifyingGlass,
  MapPin,
  NotePencil,
  PencilSimple,
  Plus,
  PushPin,
  PushPinSlash,
  ShareNetwork,
  ShieldCheck,
  Tag,
  Target,
  Trash,
} from "@phosphor-icons/react";
import type { Entity, NoteItem } from "../../engine/types";
import { canPivot } from "../../lib/entity";
import { truncateMiddle } from "../../lib/format";
import { openExternal } from "../../lib/pivot";
import { useApp, type RemovedSnapshot } from "../../store/app";
import { isManual, linkBetween, marksOf, type LinkEdge, type PhotoItem } from "../../store/merge";
import { confirmAsk, promptAsk } from "../../ui/ask";
import type { MenuEntry } from "../../ui/overlays";
import { startLinking, useBoardUI } from "./boardStore";
import { keepOriginal, originalOf } from "./media/originals";
import { openReverse, saveCleanCopy } from "./media/photoActions";
import { publicImageUrl, reverseByUrl, reverseUploadPages } from "./media/reverse";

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
  const picture = pictureUrl(e);
  if (picture) for (const r of reverseByUrl(picture)) out.push({ label: `${r.label}, this picture`, url: r.url, icon: ImageSquare });
  return out;
}

/** The public address of the picture an entity shows (an image result, or a profile picture). */
export function pictureUrl(e: Entity): string | undefined {
  if (e.type === "image") return publicImageUrl(e.url) ?? publicImageUrl(e.value);
  return publicImageUrl(e.avatar);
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
    marks: marksOf(d, ids),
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
  const images: PhotoItem[] = ids.map((id) => d.images[id]).filter(Boolean);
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
        const { id: _id, createdAt: _at, locationId: _loc, ...rest } = img;
        const id = st.addImage(rest, loc, caseId);
        // the photo comes back under a new id; the original file it was read from still belongs to it
        const original = originalOf(img.id);
        if (original) keepOriginal(id, original);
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
  const target = (s.doc.targets ?? []).includes(e.id);
  items.push({ label: target ? "No longer a target" : "Mark as target", icon: Target, onSelect: () => useApp.getState().setTarget([e.id], !target) });
  items.push({ label: "Add a tag", icon: Tag, onSelect: () => void askTag([e.id]) });
  items.push({ label: "Link to another card", icon: LineSegment, hint: "L", onSelect: () => startLinking(e.id) });
  items.push("sep");
  items.push({ label: pinned ? "Unpin" : "Pin", icon: pinned ? PushPinSlash : PushPin, onSelect: () => useApp.getState().togglePin(e.id) });
  items.push({ label: "Focus on this", icon: Crosshair, onSelect: () => ctx.focus(e.id) });
  items.push({ label: "Hide on the board", icon: EyeSlash, hint: "H", onSelect: () => hideOnBoard([e.id]) });
  items.push("sep");
  items.push({ label: "Remove from case", icon: Trash, hint: "Del", danger: true, onSelect: () => void removeFromCase([e.id]) });
  return items;
}

// ---------------------------------------------------------------- 2.1: marks, links, hiding

/** Ask for a tag and put it on these entities. */
export async function askTag(ids: string[]): Promise<void> {
  const s = useApp.getState();
  const ents = ids.map((id) => s.doc.entities[id]).filter(Boolean);
  if (!ents.length) return;
  const caseId = s.doc.id;
  const tag = await promptAsk({
    title: ents.length === 1 ? `Tag ${truncateMiddle(ents[0].label, 40)}` : `Tag ${ents.length} results`,
    body: "A word or two to group results by, such as “work”, “alias” or “ruled out”. Tags show on the cards and can be filtered in the table.",
    confirmLabel: "Add tag",
  });
  if (!tag || useApp.getState().doc.id !== caseId) return;
  useApp.getState().addTag(
    ents.map((e) => e.id),
    tag
  );
}

/** Hide cards on the board, with a way back in the message that follows. */
export function hideOnBoard(ids: string[]) {
  const s = useApp.getState();
  const ents = ids.filter((id) => s.doc.entities[id]);
  if (!ents.length) return;
  const caseId = s.doc.id;
  s.hideOnBoard(ents);
  const name = ents.length === 1 ? truncateMiddle(s.doc.entities[ents[0]].label, 40) : `${ents.length} cards`;
  s.toast(`Hid ${name} on the board`, "neutral", {
    label: "Show",
    run: () => {
      if (useApp.getState().doc.id === caseId) useApp.getState().showOnBoard(ents);
    },
  });
}

/** The second click of drawing a link: name it, then add it. */
export async function finishLink(from: string, to: string): Promise<void> {
  useBoardUI.setState({ linking: null });
  const s = useApp.getState();
  const a = s.doc.entities[from];
  const b = s.doc.entities[to];
  if (!a || !b || from === to) return;
  const caseId = s.doc.id;
  const existing = linkBetween(s.doc, from, to);
  if (existing && !isManual(existing)) {
    s.toast(`${truncateMiddle(a.label, 30)} and ${truncateMiddle(b.label, 30)} are already linked${existing.label ? ` (${existing.label})` : ""}.`, "neutral");
    return;
  }
  const label = await promptAsk({
    title: existing ? "Rename this link" : `Link ${truncateMiddle(a.label, 26)} and ${truncateMiddle(b.label, 26)}`,
    body: "Say how they are related in a few words, such as “same person” or “works at”. The label shows when you point at the link.",
    initial: existing?.label ?? "linked by hand",
    confirmLabel: existing ? "Rename" : "Add link",
  });
  if (!label || useApp.getState().doc.id !== caseId) return;
  const id = useApp.getState().addLink(from, to, label);
  if (id && !existing)
    useApp.getState().toast(`Linked ${truncateMiddle(a.label, 30)} and ${truncateMiddle(b.label, 30)}`, "good", {
      label: "Undo",
      run: () => {
        if (useApp.getState().doc.id === caseId) useApp.getState().removeLink(id);
      },
    });
}

/** Take out a hand-drawn link, with undo. */
export function removeLink(id: string) {
  const s = useApp.getState();
  const caseId = s.doc.id;
  const ed = s.removeLink(id);
  if (!ed) return;
  s.toast("Removed the link", "neutral", {
    label: "Undo",
    run: () => {
      if (useApp.getState().doc.id === caseId) useApp.getState().addLink(ed.source, ed.target, ed.label ?? "");
    },
  });
}

export async function renameLink(ed: LinkEdge): Promise<void> {
  const caseId = useApp.getState().doc.id;
  const label = await promptAsk({ title: "Rename this link", initial: ed.label ?? "", confirmLabel: "Rename" });
  if (label && useApp.getState().doc.id === caseId) useApp.getState().renameLink(ed.id, label);
}

/** The menu for a right click on a link. Only links drawn by hand can be renamed or removed. */
export function linkMenu(ed: LinkEdge): MenuEntry[] {
  const s = useApp.getState();
  const a = s.doc.entities[ed.source];
  const b = s.doc.entities[ed.target];
  const manual = isManual(ed);
  const items: MenuEntry[] = [{ section: manual ? `Drawn by hand${ed.label && ed.label !== "linked by hand" ? `: ${ed.label}` : ""}` : `Found by a source${ed.label ? `: ${ed.label}` : ""}` }];
  if (a) items.push({ label: truncateMiddle(a.label, 40), icon: Crosshair, detail: "select", onSelect: () => useApp.getState().select(a.id) });
  if (b) items.push({ label: truncateMiddle(b.label, 40), icon: Crosshair, detail: "select", onSelect: () => useApp.getState().select(b.id) });
  if (manual) {
    items.push("sep");
    items.push({ label: "Rename link", icon: PencilSimple, onSelect: () => void renameLink(ed) });
    items.push({ label: "Remove link", icon: Trash, danger: true, onSelect: () => removeLink(ed.id) });
  }
  return items;
}

export function paneMenu(ctx: { addNote: () => void; addEntity: () => void; fit: () => void; reset: () => void; find: () => void; empty: boolean; hidden: number }): MenuEntry[] {
  const out: MenuEntry[] = [
    { label: "Add a note here", icon: NotePencil, hint: "N", onSelect: ctx.addNote },
    { label: "Add an entity here", icon: Plus, onSelect: ctx.addEntity },
    "sep",
    { label: "Find on this board", icon: MagnifyingGlass, hint: "Ctrl F", disabled: ctx.empty && !ctx.hidden, onSelect: ctx.find },
    { label: "Fit to screen", icon: CornersOut, hint: "F", disabled: ctx.empty, onSelect: ctx.fit },
    { label: "Tidy the layout", icon: ArrowsClockwise, disabled: ctx.empty, onSelect: ctx.reset },
  ];
  if (ctx.hidden) out.push({ label: ctx.hidden === 1 ? "Show the hidden card" : `Show ${ctx.hidden} hidden cards`, icon: Eye, onSelect: () => useApp.getState().showOnBoard("all") });
  return out;
}

export function noteMenu(note: NoteItem): MenuEntry[] {
  return [
    { label: "Copy text", icon: Copy, disabled: !note.text.trim(), onSelect: () => void copyText(note.text, "Note copied") },
    "sep",
    { label: "Delete note", icon: Trash, danger: true, onSelect: () => void removeFromCase([note.id]) },
  ];
}

export function imageMenu(img: PhotoItem, ctx: { showLocation: (id: string) => void }): MenuEntry[] {
  const out: MenuEntry[] = [];
  out.push({ label: "Show photo details", icon: Info, onSelect: () => useApp.getState().selectPhoto(img.id) });
  if (img.locationId) out.push({ label: "Show the photo location", icon: MapPin, onSelect: () => ctx.showLocation(img.locationId!) });
  out.push({ label: "Save a copy without metadata", icon: Eraser, onSelect: () => void saveCleanCopy(img) });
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
  out.push({ section: "Search the web for this photo" });
  for (const r of reverseUploadPages()) out.push({ label: r.label, icon: ImageSquare, detail: "upload page", onSelect: () => void openReverse(r.url, true) });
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
    ...(ents.length === 2 ? [{ label: "Link these two", icon: LineSegment, onSelect: () => void finishLink(ents[0].id, ents[1].id) }] : []),
    { label: ents.length === 1 ? "Add a tag" : `Tag ${ents.length}`, icon: Tag, disabled: !ents.length, onSelect: () => void askTag(ents.map((e) => e.id)) },
    {
      label: ents.length === 1 ? "Mark as target" : `Mark ${ents.length} as targets`,
      icon: Target,
      disabled: !ents.length,
      onSelect: () =>
        useApp.getState().setTarget(
          ents.map((e) => e.id),
          true
        ),
    },
    { label: ents.length === 1 ? "Hide on the board" : `Hide ${ents.length} on the board`, icon: EyeSlash, hint: "H", disabled: !ents.length, onSelect: () => hideOnBoard(ents.map((e) => e.id)) },
    "sep",
    { label: `Remove ${ids.length} items`, icon: Trash, danger: true, onSelect: () => void removeFromCase(ids) },
  ];
}
