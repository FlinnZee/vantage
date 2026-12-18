import { describe, expect, it } from "vitest";
import { parseExif } from "../../../engine/exif";
import { hex, sha256, sha256Hex } from "./bytes";
import { pdfDate, readDocMeta } from "./docmeta";
import { fileEntities, usefulName } from "./dropped";
import { findTwins, hamming, phashFromGray } from "./phash";
import { stripMetadata } from "./strip";
import { budgetDocx, chartPng, chartWebp, harbourJpeg, objStmPdf, reportDoc, reportOdt, reportPdf } from "./testfiles";

const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);

describe("clean copy", () => {
  const files: [string, () => Uint8Array][] = [
    ["jpeg", () => harbourJpeg()],
    ["little-endian jpeg", () => harbourJpeg(true)],
    ["png", chartPng],
    ["webp", chartWebp],
  ];
  for (const [name, make] of files) {
    it(`leaves nothing behind in a ${name}`, () => {
      const src = make();
      const s = stripMetadata(src)!;
      expect(s).toBeTruthy();
      const left = Object.keys(parseExif(s.bytes)).filter((k) => k !== "orientation");
      expect(left).toEqual([]);
      expect(s.bytes.length).toBeLessThan(src.length);
      expect(s.removed.length).toBeGreaterThan(0);
      expect(text(s.bytes)).not.toContain("Daniel Hart");
    });
  }

  it("keeps a JPEG's orientation and drops what follows the picture", () => {
    const s = stripMetadata(harbourJpeg())!;
    expect(parseExif(s.bytes).orientation).toBe(6);
    expect(s.removed).toContain("pictures appended after the photo");
    expect(text(s.bytes)).not.toMatch(/made for a test|Photoshop 3\.0/);
    expect([...s.bytes.subarray(-2)]).toEqual([0xff, 0xd9]);
  });

  it("names a PNG's text chunks as text fields", () => {
    const s = stripMetadata(chartPng())!;
    expect(s.removed).toEqual(["EXIF (camera, serial numbers, GPS, times)", "text fields (authors, software, comments)", "the last-modified time"]);
  });

  it("rewrites a WebP's header to match", () => {
    const s = stripMetadata(chartWebp())!;
    expect(text(s.bytes)).not.toMatch(/EXIF|XMP /);
    expect(new DataView(s.bytes.buffer).getUint32(4, true)).toBe(s.bytes.length - 8);
    expect(s.bytes[20] & 0x0c).toBe(0);
  });

  it("refuses what it cannot follow", () => {
    expect(stripMetadata(new TextEncoder().encode("hello world, not an image"))).toBeNull();
    const b = harbourJpeg();
    const firstEnd = b.findIndex((_, i) => i > 2 && b[i] === 0xff && b[i + 1] === 0xd9);
    expect(stripMetadata(b.slice(0, firstEnd - 1))).toBeNull();
  });
});

describe("perceptual hash", () => {
  // the expected values come from imagehash's method run in NumPy on the same pixels
  const gray = (seed: number) => {
    let s = seed >>> 0;
    const rnd = () => {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      return (s >>> 16) & 0x7fff;
    };
    return Array.from({ length: 1024 }, (_, i) => {
      const x = i % 32;
      const y = (i / 32) | 0;
      return ((x * (seed + 3) + y * (seed + 7)) % 97) + (rnd() % 64) + ((x ^ y) & 15);
    });
  };
  const expected: [number, string][] = [
    [1, "c38f4b8e4a1eb3e0"],
    [2, "9a2cfd0cbcad1a58"],
    [5, "b703282bf513e783"],
    [11, "b6a4f2a42f72370a"],
    [42, "f2a8a72c24f8b6b8"],
  ];
  for (const [seed, hash] of expected) it(`matches the reference for pattern ${seed}`, () => expect(phashFromGray(gray(seed))).toBe(hash));

  it("finds twins", () => {
    expect(hamming("ffffffffffffffff", "fffffffffffffff0")).toBe(4);
    const twins = findTwins([
      { id: "a", phash: "ffff0000ffff0000", sha256: "1" },
      { id: "b", phash: "ffff0000ffff0001", sha256: "2" },
      { id: "c", phash: "0000ffff0000ffff", sha256: "3" },
      { id: "d", phash: "1234123412341234", sha256: "3" },
    ]);
    expect([...twins.entries()].sort()).toEqual([
      ["a", { id: "b", distance: 1, sameFile: false }],
      ["b", { id: "a", distance: 1, sameFile: false }],
      ["c", { id: "d", distance: 0, sameFile: true }],
      ["d", { id: "c", distance: 0, sameFile: true }],
    ]);
  });
});

describe("documents", () => {
  it("reads OpenDocument", async () => {
    expect(await readDocMeta(await reportOdt(), "report.odt")).toEqual({
      format: "OpenDocument text",
      title: "Quarterly harbour report",
      subject: "Boats & tides",
      keywords: "harbour",
      author: "Daniel Hart",
      lastModifiedBy: "Example Editor Person",
      tool: "ExampleOffice/1.0",
      created: "2023-05-04T09:15:00",
      modified: "2024-02-01T16:30:00",
      revision: "7",
      editingTime: "2 hours 5 min",
      pages: "3",
    });
  });

  it("reads Office Open XML", async () => {
    expect(await readDocMeta(await budgetDocx(), "budget.docx")).toEqual({
      format: "Word document",
      title: "Harbour budget",
      author: "Daniel Hart",
      lastModifiedBy: "Example Clerk",
      company: "Example Harbour Ltd",
      tool: "Microsoft Office Word 16.0000",
      created: "2023-01-02T03:04:05Z",
      modified: "2024-06-07T08:09:10Z",
      revision: "4",
      editingTime: "1 hour 35 min",
      pages: "2",
      template: "Normal.dotm",
    });
  });

  it("reads a PDF whose Info sits in an object stream", async () => {
    expect(await readDocMeta(objStmPdf(), "objstm.pdf")).toEqual({
      format: "PDF 1.5",
      title: "Harbour (draft)",
      author: "Daniel Hart",
      tool: "Example Writer",
      producer: "Example PDF Library 2.0",
      created: "2023-05-04T09:15:00+02:00",
      modified: "2024-02-01T16:30:00Z",
      pages: "4",
    });
  });

  it("reads a PDF with compressed XMP", async () => {
    expect(await readDocMeta(await reportPdf(), "report.pdf")).toEqual({
      format: "PDF 1.7",
      title: "Quarterly harbour report",
      author: "Daniel Hart",
      subject: "Boats & tides",
      keywords: "harbour",
      tool: "ExampleOffice Writer",
      producer: "Example PDF Library 2.0",
      created: "2023-05-04T09:15:00Z",
      pages: "1",
    });
  });

  const legacy = {
    format: "Word 97-2003 document",
    title: "Quarterly harbour report",
    subject: "Boats & tides",
    author: "Daniel Hart",
    keywords: "harbour",
    template: "Normal.dot",
    lastModifiedBy: "Example Editor Person",
    revision: "7",
    editingTime: "2 hours 5 min",
    created: "2023-05-04T09:15:00Z",
    modified: "2024-02-01T16:30:00Z",
    pages: "3",
    tool: "ExampleOffice/1.0",
    manager: "Example Manager",
    company: "Example Harbour Ltd",
  };
  it("reads a Word 97-2003 file through the mini stream", async () => {
    expect(await readDocMeta(reportDoc(), "report.doc")).toEqual(legacy);
  });
  it("reads a summary stream large enough for sectors of its own", async () => {
    expect(await readDocMeta(reportDoc({ bigSummary: true }), "report.doc")).toEqual(legacy);
  });

  it("reads PDF dates", () => {
    expect(pdfDate("D:2024")).toBe("2024-01-01");
    expect(pdfDate("D:20240231101010")).toBeUndefined();
  });

  it("never throws on a cut-off file", async () => {
    expect(await readDocMeta(new TextEncoder().encode("plain text"), "a.txt")).toBeNull();
    const files: [string, Uint8Array, number][] = [
      ["budget.docx", await budgetDocx(), 97],
      ["report.doc", reportDoc(), 301],
      ["report.pdf", await reportPdf(), 89],
    ];
    for (const [name, b, step] of files) {
      for (let cut = 0; cut < b.length; cut += step) {
        const m = await readDocMeta(b.slice(0, cut), name);
        expect(m === null || typeof m.format === "string").toBe(true);
      }
    }
  });
});

describe("dropped files", () => {
  it("skips placeholder names", () => {
    expect([usefulName("Microsoft Office User"), usefulName("admin"), usefulName("12345"), usefulName("Daniel Hart")]).toEqual([undefined, undefined, undefined, "Daniel Hart"]);
  });

  it("turns a document into a file entity with leads", async () => {
    const meta = await readDocMeta(await budgetDocx(), "budget.docx");
    const r = fileEntities({ name: "budget.docx", size: 1271, mime: "", sha: "b".repeat(64), meta }, { hashSource: true });
    const file = r.entities[0];
    expect([file.id, file.type, file.label, file.confidence]).toEqual([`file:${"b".repeat(64)}`, "file", "budget.docx", "confirmed"]);
    expect(file.times).toEqual([
      { label: "File created", at: "2023-01-02T03:04:05Z" },
      { label: "File modified", at: "2024-06-07T08:09:10Z" },
    ]);
    expect([file.props?.author, file.props?.company, file.props?.tool, file.props?.size]).toEqual(["Daniel Hart", "Example Harbour Ltd", "Microsoft Office Word 16.0000", "1.2 KB (1,271 bytes)"]);
    expect(r.entities.slice(1).map((e) => [e.type, e.value, e.confidence])).toEqual([
      ["name", "Daniel Hart", "likely"],
      ["name", "Example Clerk", "likely"],
      ["org", "Example Harbour Ltd", "likely"],
      ["hash", "b".repeat(64), "confirmed"],
    ]);
    expect(r.edges.map((e) => e.label)).toEqual(["author", "last edited by", "company", "sha256"]);
    expect(r.roles).toEqual(["author", "last editor", "company"]);
    expect(r.entities[4].props).toEqual({ algorithm: "sha256", of: "file" });
  });

  it("keeps a plain file plain, and splits an author with an address", () => {
    const plain = fileEntities({ name: "x.bin", size: 10, mime: "", sha: "c".repeat(64), meta: null }, { hashSource: false });
    expect([plain.entities.length, plain.edges.length, plain.entities[0].props]).toEqual([1, 0, { name: "x.bin", size: "10 bytes" }]);
    const mail = fileEntities({ name: "m.pdf", size: 10, mime: "", sha: "d".repeat(64), meta: { format: "PDF", author: "Daniel Hart <daniel@example.org>" } }, { hashSource: false });
    expect(mail.entities.slice(1).map((e) => [e.type, e.value])).toEqual([
      ["email", "daniel@example.org"],
      ["name", "Daniel Hart"],
    ]);
  });
});

describe("SHA-256", () => {
  const vectors: [string, string][] = [
    ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
    ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
    ["abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"],
  ];
  for (const [input, want] of vectors) {
    it(`hashes ${JSON.stringify(input.slice(0, 8))}`, async () => {
      expect(await sha256Hex(new TextEncoder().encode(input))).toBe(want);
      expect(hex(sha256(new TextEncoder().encode(input)))).toBe(want);
    });
  }

  it("gives the same answer without WebCrypto", async () => {
    const lengths = [0, 1, 55, 56, 63, 64, 65, 119, 120, 128, 200_003];
    const inputs = lengths.map((n) => new Uint8Array(n).map((_, i) => (i * 31 + n) & 0xff));
    const withSubtle = await Promise.all(inputs.map(sha256Hex));
    const own = Object.getOwnPropertyDescriptor(globalThis.crypto, "subtle");
    Object.defineProperty(globalThis.crypto, "subtle", { value: undefined, configurable: true });
    let without: string[];
    try {
      without = await Promise.all(inputs.map(sha256Hex));
    } finally {
      if (own) Object.defineProperty(globalThis.crypto, "subtle", own);
      else delete (globalThis.crypto as { subtle?: unknown }).subtle;
    }
    expect(without).toEqual(withSubtle);
    expect(globalThis.crypto.subtle).toBeTruthy();
  });
});
