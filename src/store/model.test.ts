import { describe, expect, it, vi } from "vitest";
import {
  applyBatch,
  blankCase,
  cleanTag,
  isManual,
  linkBetween,
  marksOf,
  parseCaseFile,
  removeEntities,
  restoreMarks,
  tagCounts,
  withHidden,
  withLink,
  withoutLink,
  withTags,
  withTargets,
  type Case,
} from "./merge";
import type { Entity } from "../engine/types";
import { buildDemoCase } from "../demo/demoCase";
import { buildGraphJson } from "../report/graph";
import { buildCsv, buildMarkdown } from "../report/tabular";
import { toCsv } from "../views/table/columns";

const demo = (): Case => buildDemoCase("case_demo");

/** The demo with tags, a target, two hidden cards and one hand-drawn link, as the old scratch suite built it. */
function marked() {
  const d0 = demo();
  const ids = Object.keys(d0.entities);
  const [a, b, c] = ids;
  let d = withTags(d0, [a, b], ["  Work\n alias ", "x".repeat(50)]);
  d = withTags(d, [a], [], ["WORK alias"]);
  d = withTargets(d, [a, "nope"], true);
  d = withHidden(d, [b, c], true);
  d = withHidden(d, [c], false);
  const loose = ids.find((x) => x !== a && !linkBetween(d, a, x))!;
  d = withLink(d, a, loose, "  same   person ");
  d = withLink(d, loose, a, "relabelled");
  return { d, a, b, c, loose, ids };
}

describe("tags, targets and hiding", () => {
  it("cleans and dedupes tags", () => {
    const d0 = demo();
    const [a, b] = Object.keys(d0.entities);
    const d = withTags(d0, [a, b], ["  Work\n alias ", "x".repeat(50)]);
    expect(d.tags?.[a]).toEqual(["Work alias", "x".repeat(32)]);
    expect(withTags(d, [a], ["work ALIAS"]).tags?.[a]?.length).toBe(2);
    expect(withTags(d, [a], ["WORK ALIAS"])).toBe(d);
    expect(withTags(d, ["nope"], ["a"]).tags?.nope).toBeUndefined();
    expect(cleanTag("\u0000 a\tb ")).toBe("a b");
    let many = d0;
    for (let i = 0; i < 20; i++) many = withTags(many, [a], [`t${i}`]);
    expect(many.tags?.[a]?.length).toBe(16);
  });

  it("counts tags and keeps targets and hidden cards", () => {
    const { d, a, b } = marked();
    expect(d.tags?.[a]).toEqual(["x".repeat(32)]);
    expect(tagCounts(d).map((t) => [t.tag, t.count])).toEqual([["x".repeat(32), 2], ["Work alias", 1]]);
    expect(d.targets).toEqual([a]);
    expect(d.hidden).toEqual([b]);
  });
});

describe("links drawn by hand", () => {
  it("refuses a link a source already made, and a link to itself", () => {
    const d = demo();
    const engineLink = Object.values(d.edges)[0];
    expect(withLink(d, engineLink.source, engineLink.target, "x")).toBe(d);
    const a = Object.keys(d.entities)[0];
    expect(withLink(d, a, a, "x")).toBe(d);
  });

  it("relabels either way round and stays one link", () => {
    const { d, a, loose } = marked();
    const hand = linkBetween(d, a, loose)!;
    expect([hand.label, hand.manual, isManual(hand)]).toEqual(["relabelled", true, true]);
    expect(Object.values(d.edges).filter((e) => e.manual).length).toBe(1);
  });

  it("keeps a renamed 2.0 hand link manual", () => {
    // 2.0 marked a hand link by its label alone
    const d0 = demo();
    const ids = Object.keys(d0.entities);
    const [a] = ids;
    const other = ids.find((x) => x !== a && !linkBetween(d0, a, x))!;
    const legacy = { id: "legacy", source: a, target: other, label: "linked by hand" };
    const d = { ...d0, edges: { ...d0.edges, legacy } };
    expect(isManual(legacy)).toBe(true);
    const renamed = withLink(d, a, other, "same desk");
    expect(renamed.edges.legacy).toMatchObject({ label: "same desk", manual: true });
    expect(isManual(renamed.edges.legacy)).toBe(true);
    // and every export still says a person drew it
    const jgf = JSON.parse(buildGraphJson(renamed, Date.UTC(2026, 0, 2)));
    expect(jgf.graph.edges.find((e: { metadata: { id: string } }) => e.metadata.id === "legacy")).toMatchObject({ relation: "same desk", directed: false, metadata: { manual: true } });
    expect(buildMarkdown(renamed)).toMatch(/### Linked by hand\n\n- .+: same desk/);
    // the same label again changes nothing, but still upgrades the flag on a 2.0 link
    expect(withLink(renamed, other, a, "same desk")).toBe(renamed);
    expect(withLink(d, a, other, "linked by hand").edges.legacy.manual).toBe(true);
  });

  it("removal leaves nothing behind and undo puts the marks back", () => {
    const { d, a, b } = marked();
    const marks = marksOf(d, [a, b]);
    const removed = removeEntities(d, [a, b]);
    expect(!removed.tags?.[a] && !removed.tags?.[b]).toBe(true);
    expect(removed.targets?.includes(a)).toBeFalsy();
    expect(removed.hidden?.includes(b)).toBeFalsy();
    expect(Object.values(removed.edges).some((e) => e.manual)).toBe(false);
    const back = restoreMarks(applyBatch(removed, [d.entities[a], d.entities[b]], []), marks);
    expect([back.tags?.[a], back.targets, back.hidden]).toEqual([d.tags?.[a], [a], [b]]);
    const hand = Object.values(d.edges).find((e) => e.manual)!;
    expect(withoutLink(d, hand.id).edges[hand.id]).toBeUndefined();
  });
});

describe("case files", () => {
  it("opens a 2.0 file as it is", () => {
    const opened = parseCaseFile(JSON.stringify({ vantage: "case", ...buildDemoCase("old") }), "new");
    expect(Object.keys(opened.entities).length).toBe(Object.keys(demo().entities).length);
    expect(Object.keys(opened.edges).length).toBe(Object.keys(demo().edges).length);
    expect([opened.tags, opened.targets, opened.hidden]).toEqual([undefined, undefined, undefined]);
    expect(Object.values(opened.edges).every((e) => !e.manual)).toBe(true);
  });

  it("round-trips a 2.1 file and drops junk in the new fields", () => {
    const { d, a, loose } = marked();
    const file = JSON.parse(JSON.stringify({ vantage: "case", ...d }));
    file.tags.ghost = ["x"];
    file.tags[a] = ["ok", 5, null, "ok"];
    file.targets.push("ghost", 7);
    file.hidden = "nope";
    file.edges.bad = { id: "bad", source: a, target: loose, manual: "yes" };
    file.images = {
      i1: { id: "i1", name: "p.jpg", thumb: "data:image/jpeg;base64,AA==", x: 1, y: 2, createdAt: 1, phash: "zz", sha256: "a".repeat(64), embedded: "https://example.com/x.jpg", mime: "text/html" },
      i2: { id: "i2", name: "q.jpg", thumb: "data:image/jpeg;base64,AA==", x: 1, y: 2, createdAt: 1, phash: "0123456789abcdef", embedded: "data:image/jpeg;base64,AA==", mime: "image/jpeg", bytes: 12 },
    };
    const re = parseCaseFile(JSON.stringify(file), "again");
    expect([re.tags?.[a], re.tags?.ghost]).toEqual([["ok"], undefined]);
    expect(re.targets).toEqual([a]);
    expect(re.hidden).toBeUndefined();
    expect(Object.values(re.edges).some((e) => e.manual === true && e.label === "relabelled")).toBe(true);
    expect(re.edges.bad?.manual).toBeUndefined();
    expect([re.images.i1.phash, re.images.i1.sha256?.length, re.images.i1.embedded, re.images.i1.mime]).toEqual([undefined, 64, undefined, undefined]);
    expect([re.images.i2.phash, re.images.i2.embedded, re.images.i2.mime, re.images.i2.bytes]).toEqual(["0123456789abcdef", "data:image/jpeg;base64,AA==", "image/jpeg", 12]);
  });

  it("starts a blank case 2.0-shaped", () => {
    expect(blankCase("z").version).toBe(2);
    expect(blankCase("z").tags).toBeUndefined();
  });
});

describe("exports", () => {
  it("writes the graph as JSON Graph Format with the marks", () => {
    const { d, a, b } = marked();
    const g = JSON.parse(buildGraphJson(d, Date.UTC(2026, 0, 2)));
    expect(Object.keys(g.graph)).toEqual(["id", "type", "label", "directed", "metadata", "nodes", "edges"]);
    expect(Object.keys(g.graph.nodes).length).toBe(Object.keys(d.entities).length + Object.keys(d.notes).length + Object.keys(d.images).length);
    expect(g.graph.edges.length).toBe(Object.keys(d.edges).length + Object.values(d.images).filter((i) => i.locationId).length);
    expect([g.graph.nodes[a].metadata.target, g.graph.nodes[a].metadata.tags, g.graph.nodes[b].metadata.hidden]).toEqual([true, d.tags?.[a], true]);
    expect(g.graph.edges.some((e: { metadata: { manual?: boolean }; directed: boolean; relation: string }) => e.metadata.manual && !e.directed && e.relation === "relabelled")).toBe(true);
  });

  it("keeps the 2.0 CSV columns where they were and adds the new ones last", () => {
    const { d, a } = marked();
    const lines = buildCsv(d).replace(/^\uFEFF/, "").split("\r\n");
    const head = lines[0].split(",");
    expect(head.slice(0, 17)).toEqual(["type", "label", "value", "seed", "confidence", "method", "depth", "sources", "top_severity", "findings", "latitude", "longitude", "place", "dates", "url", "properties", "id"]);
    expect(head.slice(17)).toEqual(["target", "tags"]);
    const row = lines.find((l) => l.includes(a))!;
    expect(row.endsWith(`,${a},yes,${"x".repeat(32)}`)).toBe(true);
    const table = toCsv(Object.values(d.entities), (id) => ({ tags: d.tags?.[id], target: d.targets?.includes(id) }));
    expect(table.split("\r\n")[0].endsWith("Link,Target,Tags")).toBe(true);
  });

  it("names results by their readable label in the Markdown summary", () => {
    const d0 = blankCase("md");
    const ent = (e: Partial<Entity> & Pick<Entity, "type" | "value" | "label">): Entity => ({ id: `${e.type}:${e.value}`, source: "test", ...e });
    const list = [
      ent({ type: "email", value: "ada@example.org", label: "Ada Quill" }),
      ent({ type: "url", value: "https://example.org/ada-quill/profile?tab=about", label: "Profile on example.org" }),
      ent({ type: "certificate", value: "04a1b2c3d4e5f60718293a4b5c6d7e8f9012", label: "example.org (issued 2024-03-01)" }),
      ent({ type: "transaction", value: "9f2c4a7be1d0c3f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9", label: "0.5 BTC on 2024-02-01" }),
      ent({ type: "repo", value: "https://example.org/git/ada-quill/notes", label: "ada-quill/notes" }),
      ent({ type: "asn", value: "AS64496", label: "AS64496" }),
    ];
    const d = applyBatch(d0, list, []);
    const md = buildMarkdown(d);
    expect(md).toContain("`ada@example.org`");
    for (const label of ["Profile on example.org", "example.org (issued 2024-03-01)", "0.5 BTC on 2024-02-01", "ada-quill/notes"]) expect(md).toContain(label);
    expect(md).toContain("`AS64496`");
    for (const raw of ["04a1b2c3d4e5f6", "9f2c4a7be1d0", "profile?tab=about", "/git/ada-quill"]) expect(md).not.toContain(raw);
  });

  it("lists targets and hand links in the Markdown summary", () => {
    const { d } = marked();
    const md = buildMarkdown(d);
    expect(md).toContain("### Targets");
    expect(md).toContain("### Linked by hand");
    expect(md).toContain("relabelled");
  });
});

describe("the app store", () => {
  it("renames a hand link without losing it, and backfills a photo hash without touching the case date", async () => {
    vi.stubGlobal("window", globalThis);
    const { useApp } = await import("./app");
    const d0 = demo();
    const ids = Object.keys(d0.entities);
    const [a] = ids;
    const other = ids.find((x) => x !== a && !linkBetween(d0, a, x))!;
    const photo = { id: "img1", name: "harbour.jpg", thumb: "data:image/jpeg;base64,AA==", x: 0, y: 0, createdAt: 1 };
    const doc: Case = { ...d0, edges: { ...d0.edges, legacy: { id: "legacy", source: a, target: other, label: "linked by hand" } }, images: { img1: photo }, updatedAt: 1000 };
    useApp.setState({ doc });

    useApp.getState().renameLink("legacy", "same desk");
    expect(useApp.getState().doc.edges.legacy).toMatchObject({ label: "same desk", manual: true });

    useApp.setState({ doc: { ...useApp.getState().doc, updatedAt: 1000 } });
    useApp.getState().updateImage("img1", { phash: "0123456789abcdef" }, doc.id, false);
    expect(useApp.getState().doc.images.img1.phash).toBe("0123456789abcdef");
    expect(useApp.getState().doc.updatedAt).toBe(1000);
    useApp.getState().updateImage("img1", { x: 40 }, doc.id);
    expect(useApp.getState().doc.updatedAt).toBeGreaterThan(1000);
    vi.unstubAllGlobals();
  });
});
