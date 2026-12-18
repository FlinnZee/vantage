// What the export menu and the command palette call. The builders are loaded the
// first time something is exported, so they cost nothing at start-up.

import { useApp } from "../store/app";
import { copyWithToast } from "./clipboard";
import { exportCaseFile, safeFileName, saveBytes, saveText } from "./files";

function caseOrWarn() {
  const s = useApp.getState();
  if (!Object.keys(s.doc.entities).length) {
    s.toast("This case is empty. Search for something first, then export it.", "neutral");
    return null;
  }
  return s.doc;
}

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function fail(what: string, e: unknown) {
  useApp.getState().toast(e instanceof Error ? `${what}: ${e.message}` : `${what}.`, "bad");
}

export async function exportHtmlReport(): Promise<void> {
  const doc = caseOrWarn();
  if (!doc) return;
  try {
    const { buildReportHtml } = await import("./report");
    const html = await buildReportHtml(doc);
    const path = await saveText(`${safeFileName(doc.name)} report ${stamp()}.html`, html, [{ name: "Web page", extensions: ["html"] }]);
    if (path) useApp.getState().toast("Saved the report. It opens in any browser and makes no network requests.", "good");
  } catch (e) {
    fail("The report could not be saved", e);
  }
}

export async function printReport(): Promise<void> {
  const doc = caseOrWarn();
  if (!doc) return;
  try {
    const { buildReportHtml } = await import("./report");
    const { printHtml } = await import("./print");
    await printHtml(await buildReportHtml(doc));
  } catch (e) {
    fail("The print dialog could not be opened", e);
  }
}

export async function exportEntitiesCsv(): Promise<void> {
  const doc = caseOrWarn();
  if (!doc) return;
  try {
    const { buildCsv } = await import("./tabular");
    const path = await saveText(`${safeFileName(doc.name)} entities ${stamp()}.csv`, buildCsv(doc), [{ name: "CSV", extensions: ["csv"] }]);
    if (path) useApp.getState().toast(`Saved ${Object.keys(doc.entities).length} rows as CSV`, "good");
  } catch (e) {
    fail("The CSV could not be saved", e);
  }
}

export async function copySummaryMarkdown(): Promise<void> {
  const doc = caseOrWarn();
  if (!doc) return;
  const { buildMarkdown } = await import("./tabular");
  await copyWithToast(buildMarkdown(doc), "a Markdown summary of the case");
}

export async function saveCaseFile(): Promise<void> {
  if (!caseOrWarn()) return;
  await exportCaseFile();
}

// ---------------------------------------------------------------- the board as a picture or data

function boardOrWarn() {
  const s = useApp.getState();
  const d = s.doc;
  if (!Object.keys(d.entities).length && !Object.keys(d.images).length && !Object.keys(d.notes).length) {
    s.toast("The board is empty. Search for something first, then export it.", "neutral");
    return null;
  }
  return d;
}

export async function exportGraphPng(): Promise<void> {
  const doc = boardOrWarn();
  if (!doc) return;
  try {
    const { buildGraphSvg, svgToPng } = await import("./graph");
    const pic = await buildGraphSvg(doc);
    const png = await svgToPng(pic);
    const path = await saveBytes(`${safeFileName(doc.name)} board ${stamp()}.png`, png, "image/png", [{ name: "PNG image", extensions: ["png"] }]);
    if (path) useApp.getState().toast("Saved the board as a PNG image.", "good");
  } catch (e) {
    fail("The image could not be saved", e);
  }
}

export async function exportGraphSvg(): Promise<void> {
  const doc = boardOrWarn();
  if (!doc) return;
  try {
    const { buildGraphSvg } = await import("./graph");
    const pic = await buildGraphSvg(doc);
    const path = await saveText(`${safeFileName(doc.name)} board ${stamp()}.svg`, pic.svg, [{ name: "SVG drawing", extensions: ["svg"] }]);
    if (path) useApp.getState().toast("Saved the board as an SVG drawing. It scales to any size and opens in a browser.", "good");
  } catch (e) {
    fail("The drawing could not be saved", e);
  }
}

export async function exportGraphJson(): Promise<void> {
  const doc = boardOrWarn();
  if (!doc) return;
  try {
    const { buildGraphJson } = await import("./graph");
    const path = await saveText(`${safeFileName(doc.name)} graph ${stamp()}.json`, buildGraphJson(doc), [{ name: "JSON graph", extensions: ["json"] }]);
    if (path) useApp.getState().toast("Saved every result and link as a JSON graph.", "good");
  } catch (e) {
    fail("The graph could not be saved", e);
  }
}
