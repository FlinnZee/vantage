// A document (or any other file) dropped on the board becomes a file entity: its SHA-256 is the
// value, so the same file dropped twice is one node, and what its metadata says about who made
// it becomes linked entities to follow up. Read on this machine; the file never leaves it.

import { parseExif, exifSummary } from "../../../engine/exif";
import type { Edge, Entity } from "../../../engine/types";
import { edgeId, entityId } from "../../../lib/ids";
import { fileBytes, humanSize, sha256Hex } from "./bytes";
import { readDocMeta, type DocMeta } from "./docmeta";

export const MAX_FILE = 100 * 1024 * 1024;
export const FILE_SOURCE = "File metadata";

export interface ReadFile {
  entities: Entity[];
  edges: Edge[];
  /** the file entity's id */
  fileId: string;
  meta: DocMeta | null;
  /** how many leads (names, organisations, emails) the metadata gave */
  leads: number;
  /** what those leads are, in words: "author", "last editor", "company" */
  roles: string[];
}

// what an author field says when nobody set it
const PLACEHOLDER = /^(user|users|admin|administrator|owner|unknown|author|default|standard|guest|test|pc|mac|root|me|nobody|anonymous|microsoft office user|windows user|office user|utilisateur|benutzer|usuario|utente|gebruiker|user name|your name|name)$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

/** A name from a metadata field that is worth following, or undefined for a default or junk. */
export function usefulName(v: string | undefined): string | undefined {
  const t = v?.trim();
  if (!t || t.length < 2 || t.length > 80 || PLACEHOLDER.test(t)) return undefined;
  if (!/\p{L}/u.test(t)) return undefined;
  return t;
}

const EXT_MIME: Record<string, string> = {
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
};

function mimeOf(file: File): string {
  return file.type || EXT_MIME[file.name.toLowerCase().split(".").pop() ?? ""] || "";
}

/** Read one dropped file. Throws a readable message when it cannot be read at all. */
export async function readDroppedFile(file: File, opts: { hashSource: boolean }): Promise<ReadFile> {
  const bytes = await fileBytes(file, MAX_FILE);
  const sha = await sha256Hex(bytes);
  const meta = await readDocMeta(bytes, file.name);
  return fileEntities({ name: file.name, size: bytes.length, mime: mimeOf(file), sha, meta, exif: meta ? undefined : exifProps(bytes) }, opts);
}

/** Camera details of a picture the board could not open (TIFF, HEIC with EXIF), as file props. */
function exifProps(bytes: Uint8Array): Record<string, string> | undefined {
  const x = parseExif(bytes);
  const s = exifSummary(x);
  if (!Object.keys(s).length) return undefined;
  const out: Record<string, string> = {};
  if (s.Camera) out.camera = s.Camera;
  if (s.Lens) out.lens = s.Lens;
  if (x.serial) out.camera_serial = x.serial;
  if (x.software) out.software = x.software;
  if (s.GPS) out.gps = s.GPS;
  if (x.dateTime) out.taken = x.dateTime;
  return out;
}

export interface FileFacts {
  name: string;
  size: number;
  mime: string;
  sha: string;
  meta: DocMeta | null;
  exif?: Record<string, string>;
}

/** The file entity and what its metadata leads to. Pure, so it can be checked without a browser. */
export function fileEntities(f: FileFacts, opts: { hashSource: boolean }): ReadFile {
  const m = f.meta;
  const fileId = entityId("file", f.sha);
  const props: Record<string, string> = {
    name: f.name,
    size: `${humanSize(f.size)}${f.size >= 1024 ? ` (${f.size.toLocaleString("en-US")} bytes)` : ""}`,
    ...(f.mime ? { mime: f.mime } : {}),
    ...(m
      ? {
          format: m.format,
          ...(m.title ? { title: m.title } : {}),
          ...(m.subject ? { subject: m.subject } : {}),
          ...(m.keywords ? { keywords: m.keywords } : {}),
          ...(m.comments ? { comments: m.comments } : {}),
          ...(m.author ? { author: m.author } : {}),
          ...(m.lastModifiedBy ? { last_modified_by: m.lastModifiedBy } : {}),
          ...(m.company ? { company: m.company } : {}),
          ...(m.manager ? { manager: m.manager } : {}),
          ...(m.tool ? { tool: m.tool } : {}),
          ...(m.producer ? { producer: m.producer } : {}),
          ...(m.history?.length ? { edited_with: m.history.join(", ") } : {}),
          ...(m.created ? { created: m.created } : {}),
          ...(m.modified ? { modified: m.modified } : {}),
          ...(m.printed ? { printed: m.printed } : {}),
          ...(m.revision ? { revision: m.revision } : {}),
          ...(m.editingTime ? { editing_time: m.editingTime } : {}),
          ...(m.pages ? { pages: m.pages } : {}),
          ...(m.template ? { template: m.template } : {}),
          ...(m.encrypted ? { encrypted: "yes, so only the unencrypted metadata was read" } : {}),
        }
      : {}),
    ...(f.exif ?? {}),
  };
  const times = [
    m?.created ? { label: "File created", at: m.created } : null,
    m?.modified ? { label: "File modified", at: m.modified } : null,
    m?.printed ? { label: "File printed", at: m.printed } : null,
    f.exif?.taken ? { label: "Photo taken", at: f.exif.taken } : null,
  ].filter((t): t is { label: string; at: string } => !!t);

  const file: Entity = {
    id: fileId,
    type: "file",
    value: f.sha,
    label: f.name,
    source: FILE_SOURCE,
    sources: [FILE_SOURCE],
    confidence: "confirmed",
    method: m ? "metadata read from the file on this machine" : "read from the file on this machine",
    depth: 0,
    props,
    times: times.length ? times : undefined,
  };
  const entities: Entity[] = [file];
  const edges: Edge[] = [];
  let leads = 0;
  const roles: string[] = [];
  const link = (e: Entity, label: string) => {
    if (!entities.some((x) => x.id === e.id)) entities.push(e);
    const id = `${edgeId(fileId, e.id)}`;
    if (!edges.some((x) => x.id === id)) edges.push({ id, source: fileId, target: e.id, label });
  };
  const derived = (type: "name" | "email" | "org", value: string, field: string): Entity => ({
    id: entityId(type, value),
    type,
    value: type === "email" ? value.toLowerCase() : value,
    label: value,
    source: FILE_SOURCE,
    sources: [FILE_SOURCE],
    // the file says so for certain; whether it is a real person or the owner of a borrowed computer is another matter
    confidence: "likely",
    method: `${field} field in the metadata of ${f.name}`,
    depth: 1,
  });
  const person = (raw: string | undefined, field: string, label: string, role: string) => {
    const v = usefulName(raw);
    if (!v) return;
    roles.push(role);
    // "Daniel Hart <daniel@example.org>" and plain addresses both give the address
    const mail = /<([^>\s]+@[^>\s]+)>/.exec(v)?.[1] ?? (EMAIL.test(v) ? v : undefined);
    const name = usefulName(v.replace(/<[^>]*>/, "").trim());
    if (mail && EMAIL.test(mail)) {
      link(derived("email", mail, field), label);
      leads++;
    }
    if (name && !EMAIL.test(name)) {
      link(derived("name", name, field), label);
      leads++;
    }
  };
  person(m?.author, "author", "author", "author");
  if (m?.lastModifiedBy && m.lastModifiedBy !== m.author) person(m.lastModifiedBy, "last modified by", "last edited by", "last editor");
  const company = usefulName(m?.company);
  if (company) {
    link(derived("org", company, "company"), "company");
    leads++;
    roles.push("company");
  }
  if (opts.hashSource) {
    link(
      {
        id: entityId("hash", f.sha),
        type: "hash",
        value: f.sha,
        label: `SHA-256 of ${f.name}`,
        source: FILE_SOURCE,
        sources: [FILE_SOURCE],
        confidence: "confirmed",
        method: "computed from the file on this machine",
        depth: 1,
        props: { algorithm: "sha256", of: "file" },
      },
      "sha256"
    );
  }
  return { entities, edges, fileId, meta: m, leads, roles };
}
