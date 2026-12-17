// Saving and opening files. Under Tauri this uses native dialogs; in a browser it
// falls back to a download link and a file picker.

import { isTauri } from "../engine/api";
import type { CaseDoc } from "../engine/types";
import { useApp } from "../store/app";
import { loadCase } from "../store/persist";

export async function saveText(defaultName: string, text: string, filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (isTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ defaultPath: defaultName, filters });
    if (!path) return null;
    const { writeTextFile } = await import("@tauri-apps/plugin-fs");
    await writeTextFile(path, text);
    return path;
  }
  const ext = defaultName.split(".").pop()?.toLowerCase();
  const type = ext === "html" ? "text/html" : ext === "csv" ? "text/csv" : "application/octet-stream";
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = defaultName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return defaultName;
}

// Cases with thousands of results are a few megabytes; anything far beyond that is not one.
const MAX_OPEN_BYTES = 64 * 1024 * 1024;

export async function openText(filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (isTauri()) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const path = await open({ multiple: false, directory: false, filters });
    if (!path || Array.isArray(path)) return null;
    const { readTextFile } = await import("@tauri-apps/plugin-fs");
    return readTextFile(path);
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = filters.flatMap((f) => f.extensions.map((e) => `.${e}`)).join(",");
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      if (file.size > MAX_OPEN_BYTES) return reject(new Error("that file is larger than any case Vantage writes"));
      resolve(await file.text());
    };
    // without this the promise would wait forever when the picker is dismissed
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

export function safeFileName(name: string): string {
  // characters Windows refuses in a file name become spaces, so "Demo: ada" saves as "Demo ada"
  return (
    name
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80) || "case"
  );
}

export async function exportCaseFile(caseId?: string): Promise<void> {
  const s = useApp.getState();
  const doc: CaseDoc | undefined = !caseId || caseId === s.doc.id ? s.doc : await loadCase(caseId);
  if (!doc) return;
  try {
    const path = await saveText(`${safeFileName(doc.name)}.vantage`, JSON.stringify({ vantage: "case", ...doc }, null, 1), [
      { name: "Vantage case", extensions: ["vantage"] },
    ]);
    if (path) s.toast(`Saved ${doc.name}`, "good");
  } catch (e) {
    s.toast(e instanceof Error ? `Could not save the case: ${e.message}` : "Could not save the case.", "bad");
  }
}

export async function importCaseFile(): Promise<void> {
  const s = useApp.getState();
  try {
    const text = await openText([{ name: "Vantage case", extensions: ["vantage", "json"] }]);
    if (text) await s.importCase(text);
  } catch (e) {
    s.toast(e instanceof Error ? `Could not open the file: ${e.message}` : "Could not open the file.", "bad");
  }
}
