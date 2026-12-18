// Crafted files that once froze the board for minutes: unclosed tags fed to lazy regexes, and
// near misses that made each look-up read to the end of the file. Each must now parse quickly.
import { describe, expect, it } from "vitest";
import { parseExif, parseXmp, xmlField } from "../../../engine/exif";
import { readCfb, readDocMeta } from "./docmeta";
import { cat, compoundFile, deflate, latin1, pdf, pdfStream, pngChunk, tinyJpeg, utf8, zip, zlibStored } from "./testfiles";

const BUDGET_MS = 200;
const N = 80_000;

function timed<T>(run: () => T): [T, number] {
  const t0 = performance.now();
  const out = run();
  return [out, performance.now() - t0];
}

async function timedAsync<T>(run: () => Promise<T>): Promise<[T, number]> {
  const t0 = performance.now();
  const out = await run();
  return [out, performance.now() - t0];
}

/** Every `new Uint8Array(n)` made while `run` runs: the largest and the sum. */
async function allocations(run: () => Promise<unknown> | unknown): Promise<{ largest: number; total: number }> {
  const Real = Uint8Array;
  const seen = { largest: 0, total: 0 };
  class Watched extends Real {
    constructor(...args: unknown[]) {
      super(...(args as [number]));
      if (typeof args[0] === "number") {
        seen.largest = Math.max(seen.largest, args[0]);
        seen.total += args[0];
      }
    }
  }
  (globalThis as { Uint8Array: unknown }).Uint8Array = Watched;
  try {
    await run();
  } finally {
    (globalThis as { Uint8Array: unknown }).Uint8Array = Real;
  }
  return seen;
}

describe("files built to stall the parsers", () => {
  it("a docx whose core.xml repeats an unclosed <dc:title>", async () => {
    const docx = await zip([
      ["[Content_Types].xml", "<Types>wordprocessingml</Types>"],
      ["docProps/core.xml", "<cp:coreProperties>" + "<dc:title>".repeat(N)],
    ]);
    const [meta, ms] = await timedAsync(() => readDocMeta(docx, "redos.docx"));
    expect(meta).toEqual({ format: "Word document" });
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it("a PDF of repeated unclosed <x:xmpmeta", async () => {
    const b = cat(latin1("%PDF-1.4\n"), latin1("<x:xmpmeta ".repeat(N)), latin1("\n%%EOF\n"));
    const [meta, ms] = await timedAsync(() => readDocMeta(b, "redos.pdf"));
    expect(meta).toEqual({ format: "PDF 1.4" });
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it("a PNG whose XMP repeats an unclosed <dc:title>", () => {
    const xmp = "<x:xmpmeta>" + "<dc:title>".repeat(N);
    const png = cat(
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
      pngChunk("IHDR", Uint8Array.from([0, 0, 0, 8, 0, 0, 0, 8, 8, 0, 0, 0, 0])),
      pngChunk("iTXt", cat(latin1("XML:com.adobe.xmp\0\0\0\0\0"), utf8(xmp))),
      pngChunk("IDAT", zlibStored(new Uint8Array(72))),
      pngChunk("IEND", new Uint8Array(0))
    );
    const [x, ms] = timed(() => parseExif(png));
    expect(x).toEqual({});
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  // 250 KB of each, just under the cap, straight into the field reader
  const big = (unit: string, head = "", tail = "") => head + unit.repeat(Math.floor((250_000 - head.length - tail.length) / unit.length)) + tail;
  const xmlCases: [string, string, string][] = [
    ["unclosed elements", big("<dc:title>"), "dc:title"],
    ["start tags that never end", big("<dc:title a="), "dc:title"],
    ["closing tags without their >", big("</dc:title", "<dc:title>"), "dc:title"],
    ["attributes without a closing quote", big(' dc:title="'), "dc:title"],
    ["single-quoted attributes without a closing quote", big(" dc:title='"), "dc:title"],
    ["list items that never close", big("<rdf:li>", "<dc:title>", "</dc:title>"), "dc:title"],
    ["CDATA that never closes", big("<![CDATA[", "<dc:title>", "</dc:title>"), "dc:title"],
    ["markup that never closes", big("<", "<dc:title>", "</dc:title>"), "dc:title"],
    ["character references", big("&#x0000000", "<dc:title>", "</dc:title>"), "dc:title"],
    ["a name that almost matches", big("<dc:titlex>"), "dc:title"],
  ];
  for (const [name, xml, field] of xmlCases) {
    it(`XML fields: ${name}`, () => {
      const [, ms] = timed(() => xmlField(xml, field));
      expect(ms).toBeLessThan(BUDGET_MS);
    });
  }

  it("XMP editing history that never closes", () => {
    for (const xml of [big(' stEvt:softwareAgent="', "<x:xmpmeta>"), big("<stEvt:softwareAgent>", "<x:xmpmeta>")]) {
      const [x, ms] = timed(() => parseXmp(xml));
      expect(x?.history?.length ?? 0).toBeLessThanOrEqual(12);
      expect(ms).toBeLessThan(BUDGET_MS);
    }
  });

  it("XML text past the cap is not read at all", () => {
    const xml = "<r>" + " ".repeat(300_000) + "<dc:title>Late</dc:title></r>";
    expect(xmlField(xml, "dc:title")).toBeUndefined();
    expect(xmlField("<r><dc:title>Early</dc:title>" + " ".repeat(300_000) + "</r>", "dc:title")).toBe("Early");
  });

  const pdfCases: [string, () => Uint8Array][] = [
    ["object-stream markers with no object around them", () => latin1("%PDF-1.5\n" + "/Type /ObjStm ".repeat(N))],
    ["metadata markers with no object around them", () => latin1("%PDF-1.5\n" + "/Subtype /XML ".repeat(N))],
    ["object streams that never end", () => latin1("%PDF-1.5\n" + "1 0 obj << /Type /ObjStm /N 1 /First 4 >>\nstream\n".repeat(20_000))],
    ["an Info dictionary with a hex string that never closes", () => latin1("%PDF-1.4\n1 0 obj << /Title <" + "41".repeat(1_000_000) + "\ntrailer << /Info 1 0 R >>\n")],
    ["an Info dictionary with an endless name", () => latin1("%PDF-1.4\n1 0 obj << /" + "A".repeat(2_000_000) + "\ntrailer << /Info 1 0 R >>\n")],
    ["thousands of object headers", () => latin1("%PDF-1.4\n" + Array.from({ length: N }, (_, i) => `${i} 0 obj << /Title (x) >> endobj\n`).join("") + "trailer << /Info 5 0 R /Root 7 0 R >>\n")],
  ];
  for (const [name, make] of pdfCases) {
    it(`PDF: ${name}`, async () => {
      const b = make();
      const [meta, ms] = await timedAsync(() => readDocMeta(b, "crafted.pdf"));
      expect(meta?.format).toMatch(/^PDF/);
      expect(ms).toBeLessThan(BUDGET_MS * 2);
    });
  }

  it("PDF object streams unpack to at most 16 MB in all", async () => {
    // 64 object streams of 4 MB of spaces each: 256 MB once unpacked, 256 KB on disk
    const spaces = await deflate(new Uint8Array(4 * 1024 * 1024).fill(0x20), "deflate");
    const objects: [number, Uint8Array | string][] = Array.from({ length: 64 }, (_, i) => [i + 10, pdfStream("/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode", spaces)]);
    objects.push([1, "<< /Type /Catalog /Pages 99 0 R >>"]);
    const b = pdf("1.5", objects, "/Root 1 0 R /Info 98 0 R");
    const seen = await allocations(() => readDocMeta(b, "streams.pdf"));
    expect(seen.total).toBeLessThanOrEqual(16 * 1024 * 1024 + 64 * 1024);
  });

  it("more object headers than are indexed: the newest objects past the index are still found", async () => {
    // 400k bare headers, then a newer Info, catalog and page tree than the ones at the top
    const filler = Array.from({ length: 400_000 }, (_, i) => `${i + 10} 0 obj\n`).join("");
    const b = utf8(
      "%PDF-1.4\n1 0 obj << /Title (Old notes) >> endobj\n" +
        filler +
        "1 0 obj << /Title (Field notes) /Author (Daniel Hart) >> endobj\n2 0 obj << /Type /Catalog /Pages 3 0 R >> endobj\n3 0 obj << /Type /Pages /Count 4 >> endobj\n" +
        "trailer << /Info 1 0 R /Root 2 0 R >>\n"
    );
    const [meta, ms] = await timedAsync(() => readDocMeta(b, "headers.pdf"));
    expect(meta).toMatchObject({ title: "Field notes", author: "Daniel Hart", pages: "4" });
    expect(ms).toBeLessThan(BUDGET_MS * 2);
  });

  it("millions of bare object headers read about as fast as before the index", async () => {
    const parts: string[] = [];
    for (let i = 0; i < 2_000_000; i++) parts.push(`${i} 0 obj\n`);
    const b = utf8("%PDF-1.4\n" + parts.join("") + "trailer << /Info 1 0 R /Root 2 0 R >>\n");
    const [meta, ms] = await timedAsync(() => readDocMeta(b, "headers.pdf"));
    expect(meta?.format).toBe("PDF 1.4");
    expect(ms).toBeLessThan(BUDGET_MS * 2);
  });

  it("an object reused under a newer generation is read by that generation only", async () => {
    const file = (ref: string) => latin1(`%PDF-1.4\n5 0 obj << /Title (Removed) >> endobj\n5 1 obj << /Title (Current) >> endobj\ntrailer << /Info ${ref} >>\n`);
    expect((await readDocMeta(file("5 1 R"), "gen.pdf"))?.title).toBe("Current");
    expect((await readDocMeta(file("5 0 R"), "gen.pdf"))?.title).toBeUndefined();
  });

  it("an uncompressed object stream whose head claims the whole file", async () => {
    // 24 MB of "n 0 " pairs under a /First and /N that cover all of it
    const size = 24 * 1024 * 1024;
    const pairs: string[] = [];
    for (let i = 100_000, len = 0; len < size; i++) {
      const pair = `${i} 0 `;
      pairs.push(pair);
      len += pair.length;
    }
    const data = pairs.join("");
    const b = utf8(`%PDF-1.5\n1 0 obj << /Type /ObjStm /N 99999999 /First ${data.length} /Length ${data.length} >>\nstream\n${data}\nendstream\nendobj\ntrailer << /Info 98 0 R >>\n`);
    const [meta, ms] = await timedAsync(() => readDocMeta(b, "head.pdf"));
    expect(meta?.format).toBe("PDF 1.5");
    expect(ms).toBeLessThan(BUDGET_MS * 2);
  });

  it("an uncompressed object stream is still read", async () => {
    const info = "<< /Title (Harbour survey) /Author (Daniel Hart) >>";
    const head = "5 0 ";
    const b = pdf("1.5", [[4, pdfStream(`/Type /ObjStm /N 1 /First ${head.length}`, latin1(head + info))]], "/Info 5 0 R");
    expect(await readDocMeta(b, "plain-stream.pdf")).toMatchObject({ title: "Harbour survey", author: "Daniel Hart" });
  });

  it("a compound file that claims a huge mini stream allocates only what the file holds", async () => {
    // a valid file, then its root entry rewritten to claim a 4 GB mini stream and its FAT to loop
    // the root's chain through every sector the header lists
    const doc = compoundFile([
      ["WordDocument", new Uint8Array(4608)],
      ["\u0005SummaryInformation", new Uint8Array(200)],
    ]);
    const dv = new DataView(doc.buffer);
    const dirAt = (dv.getUint32(0x30, true) + 1) * 512;
    dv.setUint32(dirAt + 0x78, 0xfffffff0, true);
    for (let i = 0; i < 109; i++) dv.setUint32(0x4c + i * 4, 0, true);
    dv.setUint16(0x1e, 12, true); // 4096-byte sectors: the old reader sized buffers by sector count alone
    const padded = cat(doc, new Uint8Array(300 * 1024));
    const seen = await allocations(() => readCfb(padded, "crafted.doc"));
    expect(seen.largest).toBeLessThanOrEqual(padded.length);
    const [, ms] = timed(() => readCfb(padded, "crafted.doc"));
    expect(ms).toBeLessThan(BUDGET_MS);
  });

  it("a compound file whose header says every stream is small", () => {
    const doc = compoundFile([["\u0005SummaryInformation", new Uint8Array(200)]]);
    new DataView(doc.buffer).setUint32(0x38, 0xffffffff, true);
    expect(readCfb(doc, "x.doc")).toEqual({ format: "Word 97-2003 document" });
  });

  it("a real-looking JPEG survives all of the above", () => {
    expect(parseExif(tinyJpeg())).toEqual({});
  });
});
