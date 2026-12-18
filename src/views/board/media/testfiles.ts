// Small made-up files for the parser tests, built in code so no binary fixture sits in the
// repository. Daniel Hart, Example Harbour Ltd, the Examplecam and every date here are invented.
// Nothing in the app imports this file.

export const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
export const utf8 = (s: string) => new TextEncoder().encode(s);

export function cat(...parts: (Uint8Array | number[])[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const u16be = (v: number) => [(v >> 8) & 0xff, v & 0xff];
const u32be = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
const u16le = (v: number) => [v & 0xff, (v >> 8) & 0xff];
const u32le = (v: number) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC_TABLE[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** zlib data in stored (uncompressed) blocks: valid for any inflater, and needs no compressor. */
export function zlibStored(data: Uint8Array): Uint8Array {
  const blocks: number[][] = [];
  for (let at = 0; at < data.length || !blocks.length; at += 0xffff) {
    const part = data.subarray(at, at + 0xffff);
    const last = at + 0xffff >= data.length ? 1 : 0;
    blocks.push([last, ...u16le(part.length), ...u16le(~part.length & 0xffff), ...part]);
  }
  let a = 1;
  let b = 0;
  for (const x of data) {
    a = (a + x) % 65521;
    b = (b + a) % 65521;
  }
  return cat([0x78, 0x01], ...blocks, u32be(((b << 16) | a) >>> 0));
}

/** Compressed with the platform's own deflate, as a real writer would. */
export async function deflate(data: Uint8Array, format: "deflate" | "deflate-raw"): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream(format));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// ------------------------------------------------------------------ EXIF

type Field = [tag: number, type: number, count: number, value: number[]];

function ifd(entries: Field[], start: number, next: number, le: boolean): number[] {
  const u16 = le ? u16le : u16be;
  const u32 = le ? u32le : u32be;
  const sorted = [...entries].sort((a, b) => a[0] - b[0]);
  const out: number[] = [...u16(sorted.length)];
  const data: number[] = [];
  const dataAt = start + 2 + sorted.length * 12 + 4;
  for (const [tag, type, count, val] of sorted) {
    out.push(...u16(tag), ...u16(type), ...u32(count));
    if (val.length <= 4) out.push(...val, ...Array(4 - val.length).fill(0));
    else {
      out.push(...u32(dataAt + data.length));
      data.push(...val);
      if (data.length % 2) data.push(0);
    }
  }
  return [...out, ...u32(next), ...data];
}

/** A TIFF block: IFD0 with the Exif and GPS IFDs, and IFD1 carrying `thumb` as a JPEG preview. */
export function exifTiff(thumb: Uint8Array, le = false): Uint8Array {
  const u16 = le ? u16le : u16be;
  const u32 = le ? u32le : u32be;
  const asc = (s: string): [number, number, number[]] => [2, s.length + 1, [...latin1(s), 0]];
  const rat = (...pairs: [number, number][]): [number, number, number[]] => [5, pairs.length, pairs.flatMap(([a, b]) => [...u32(a), ...u32(b)])];
  const short = (v: number): [number, number, number[]] => [3, 1, u16(v)];
  const long = (v: number): [number, number, number[]] => [4, 1, u32(v)];
  const ucs2 = (s: string): [number, number, number[]] => {
    const b = [...Array.from(s).flatMap((c) => u16le(c.charCodeAt(0))), 0, 0];
    return [1, b.length, b];
  };
  const build = (o: { exif: number; gps: number; ifd1: number; thumb: number }) => {
    const ifd0: Field[] = [
      [0x010f, ...asc("Examplecam")],
      [0x0110, ...asc("Examplecam X100")],
      [0x0112, ...short(6)],
      [0x0131, ...asc("Firmware 1.02")],
      [0x0132, ...asc("2024:09:01 10:00:00")],
      [0x013b, ...asc("Daniel Hart")],
      [0x013c, ...asc("DANIEL-LAPTOP")],
      [0x8298, ...asc("(c) Daniel Hart")],
      [0x010e, ...asc("Harbour at dawn")],
      [0x9c9d, ...ucs2("Daniel Q.")],
      [0x9c9e, ...ucs2("harbour; boats")],
      [0x8769, ...long(o.exif)],
      [0x8825, ...long(o.gps)],
    ];
    const exif: Field[] = [
      [0x9003, ...asc("2024:08:03 17:42:00")],
      [0x9004, ...asc("2024:08:03 17:42:00")],
      [0x9011, ...asc("+02:00")],
      [0x829a, ...rat([1, 250])],
      [0x829d, ...rat([28, 10])],
      [0x8827, ...short(200)],
      [0xa430, ...asc("Daniel Hart")],
      [0xa431, ...asc("SN-000123")],
      [0xa434, ...asc("Example 35mm f/1.8")],
      [0xa435, ...asc("LN-998877")],
      [0xa420, ...asc("0123456789abcdef0123456789abcdef")],
      [0x9286, 7, 20, [...latin1("ASCII\0\0\0"), ...latin1("test comment")]],
    ];
    const gps: Field[] = [
      [1, ...asc("N")],
      [2, ...rat([51, 1], [30, 1], [0, 1])],
      [3, ...asc("W")],
      [4, ...rat([0, 1], [7, 1], [30, 1])],
      [5, 1, 1, [0]],
      [6, ...rat([125, 10])],
      [7, ...rat([15, 1], [42, 1], [5, 1])],
      [0x10, ...asc("T")],
      [0x11, ...rat([2145, 10])],
      [0x1d, ...asc("2024:08:03")],
    ];
    const ifd1: Field[] = [
      [0x0103, ...short(6)],
      [0x0201, ...long(o.thumb)],
      [0x0202, ...long(thumb.length)],
    ];
    return [ifd(ifd0, 8, o.ifd1, le), ifd(exif, o.exif, 0, le), ifd(gps, o.gps, 0, le), ifd(ifd1, o.ifd1, 0, le)];
  };
  const o = { exif: 0, gps: 0, ifd1: 0, thumb: 0 };
  for (let pass = 0; pass < 3; pass++) {
    const [b0, be, bg, b1] = build(o);
    o.exif = 8 + b0.length;
    o.gps = o.exif + be.length;
    o.ifd1 = o.gps + bg.length;
    o.thumb = o.ifd1 + b1.length;
  }
  const head = le ? [0x49, 0x49, 0x2a, 0, ...u32le(8)] : [0x4d, 0x4d, 0, 0x2a, ...u32be(8)];
  return cat(head, ...build(o), thumb);
}

export const XMP = `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/"
 xmlns:xmpMM="http://ns.adobe.com/xap/1.0/mm/" xmlns:stEvt="http://ns.adobe.com/xap/1.0/sType/ResourceEvent#"
 xmp:CreatorTool="Example Photo Editor 3.1" xmp:ModifyDate="2024-09-01T10:00:00+02:00">
<dc:creator><rdf:Seq><rdf:li>Daniel Hart</rdf:li></rdf:Seq></dc:creator>
<xmpMM:History><rdf:Seq>
<rdf:li stEvt:action="saved" stEvt:softwareAgent="Example Photo Editor 3.0"/>
<rdf:li stEvt:action="saved" stEvt:softwareAgent="Example Photo Editor 3.1"/>
</rdf:Seq></xmpMM:History>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;

// ------------------------------------------------------------------ JPEG

export function jpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  return cat([0xff, marker, ...u16be(payload.length + 2)], payload);
}

/**
 * A real baseline JPEG, mid grey, `w` x `h`: every block has a zero DC difference and ends at
 * once, so the one-code Huffman tables below are all it needs.
 */
export function tinyJpeg(w = 16, h = 16): Uint8Array {
  const blocks = Math.ceil(w / 8) * Math.ceil(h / 8);
  const bits = "00".repeat(blocks).padEnd(Math.ceil((blocks * 2) / 8) * 8, "1");
  const scan = Array.from({ length: bits.length / 8 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2));
  const counts = [1, ...Array(15).fill(0)];
  return cat(
    [0xff, 0xd8],
    jpegSegment(0xe0, cat(latin1("JFIF\0"), [1, 1, 0, 0, 1, 0, 1, 0, 0])),
    jpegSegment(0xdb, cat([0], Array(64).fill(1))),
    jpegSegment(0xc0, cat([8], u16be(h), u16be(w), [1, 1, 0x11, 0])),
    jpegSegment(0xc4, cat([0x00], counts, [0])),
    jpegSegment(0xc4, cat([0x10], counts, [0])),
    jpegSegment(0xda, Uint8Array.from([1, 1, 0, 0, 63, 0])),
    scan,
    [0xff, 0xd9]
  );
}

/**
 * A photo with everything a phone or editor leaves in: EXIF with GPS and a preview, XMP, IPTC,
 * a comment, and a second picture with its own EXIF appended after the end.
 */
export function harbourJpeg(le = false): Uint8Array {
  const thumb = tinyJpeg(8, 8);
  const exif = jpegSegment(0xe1, cat(latin1("Exif\0\0"), exifTiff(thumb, le)));
  const xmp = jpegSegment(0xe1, cat(latin1("http://ns.adobe.com/xap/1.0/\0"), utf8(XMP)));
  const iptc = jpegSegment(0xed, cat(latin1("Photoshop 3.0\0"), latin1("8BIM\x04\x04\0\0\0\0\0\x05"), latin1("\x1c\x02\x78\0\x01x")));
  const com = jpegSegment(0xfe, latin1("made for a test"));
  const body = tinyJpeg(32, 24).subarray(2);
  const appended = cat([0xff, 0xd8], exif, tinyJpeg(8, 8).subarray(2));
  return cat([0xff, 0xd8], exif, xmp, iptc, com, body, appended);
}

// ------------------------------------------------------------------ PNG and WebP

export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const td = cat(latin1(type), data);
  return cat(u32be(data.length), td, u32be(crc32(td)));
}

/** A grey PNG with EXIF, two text fields, a modification time and an XMP packet. */
export function chartPng(): Uint8Array {
  const w = 20;
  const h = 15;
  const rows = cat(...Array.from({ length: h }, (_, y) => [0, ...Array.from({ length: w }, (_, x) => (x * 9 + y * 5) & 0xff)]));
  return cat(
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    pngChunk("IHDR", cat(u32be(w), u32be(h), [8, 0, 0, 0, 0])),
    pngChunk("eXIf", exifTiff(tinyJpeg(8, 8))),
    pngChunk("tEXt", latin1("Author\0Daniel Hart")),
    pngChunk("tEXt", latin1("Comment\0made for a test")),
    pngChunk("tIME", Uint8Array.from([...u16be(2024), 9, 1, 10, 0, 0])),
    pngChunk("iTXt", cat(latin1("XML:com.adobe.xmp\0\0\0\0\0"), utf8(XMP))),
    pngChunk("IDAT", zlibStored(rows)),
    pngChunk("IEND", new Uint8Array(0))
  );
}

function riffChunk(type: string, data: Uint8Array): Uint8Array {
  return cat(latin1(type), u32le(data.length), data, data.length % 2 ? [0] : []);
}

/** An extended WebP (VP8X) with EXIF and XMP chunks around a placeholder lossless frame. */
export function chartWebp(): Uint8Array {
  const vp8x = cat([0x0c, 0, 0, 0], [19, 0, 0], [14, 0, 0]);
  const frame = Uint8Array.from([0x2f, 0x13, 0xc0, 0x03, 0x00, 0x07, 0x10, 0x11, 0x00]);
  const body = cat(latin1("WEBP"), riffChunk("VP8X", vp8x), riffChunk("VP8L", frame), riffChunk("EXIF", exifTiff(tinyJpeg(8, 8))), riffChunk("XMP ", utf8(XMP)));
  return cat(latin1("RIFF"), u32le(body.length), body);
}

// ------------------------------------------------------------------ ZIP (docx, odt)

/** A zip archive. Entries named in `stored` are kept uncompressed, the rest deflated. */
export async function zip(files: [string, string][], stored: string[] = []): Promise<Uint8Array> {
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const data = utf8(text);
    const method = stored.includes(name) ? 0 : 8;
    const body = method ? await deflate(data, "deflate-raw") : data;
    const n = utf8(name);
    const crc = crc32(data);
    const common = [...u16le(20), ...u16le(0), ...u16le(method), ...u16le(0), ...u16le(0x21), ...u32le(crc), ...u32le(body.length), ...u32le(data.length), ...u16le(n.length), ...u16le(0)];
    const head = cat(u32le(0x04034b50), common, n, body);
    central.push(cat(u32le(0x02014b50), u16le(20), common, u16le(0), u16le(0), u16le(0), u32le(0), u32le(offset), n));
    local.push(head);
    offset += head.length;
  }
  const dir = cat(...central);
  const end = cat(u32le(0x06054b50), [0, 0, 0, 0], u16le(files.length), u16le(files.length), u32le(dir.length), u32le(offset), [0, 0]);
  return cat(...local, dir, end);
}

export const DOCX_CORE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>Harbour budget</dc:title><dc:creator>Daniel Hart</dc:creator><cp:lastModifiedBy>Example Clerk</cp:lastModifiedBy><cp:revision>4</cp:revision>
<dcterms:created xsi:type="dcterms:W3CDTF">2023-01-02T03:04:05Z</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">2024-06-07T08:09:10Z</dcterms:modified>
</cp:coreProperties>`;

export function budgetDocx(core = DOCX_CORE): Promise<Uint8Array> {
  const app = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Template>Normal.dotm</Template><TotalTime>95</TotalTime><Pages>2</Pages><Application>Microsoft Office Word</Application><Company>Example Harbour Ltd</Company><AppVersion>16.0000</AppVersion></Properties>`;
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`;
  return zip([
    ["[Content_Types].xml", types],
    ["docProps/core.xml", core],
    ["docProps/app.xml", app],
    ["word/document.xml", "<w:document/>"],
  ]);
}

export function reportOdt(): Promise<Uint8Array> {
  const meta = `<?xml version="1.0" encoding="UTF-8"?>
<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" office:version="1.3">
<office:meta>
<meta:initial-creator>Daniel Hart</meta:initial-creator>
<dc:creator>Example Editor Person</dc:creator>
<meta:creation-date>2023-05-04T09:15:00</meta:creation-date>
<dc:date>2024-02-01T16:30:00</dc:date>
<meta:generator>ExampleOffice/1.0</meta:generator>
<dc:title>Quarterly harbour report</dc:title>
<dc:subject>Boats &amp; tides</dc:subject>
<meta:keyword>harbour</meta:keyword>
<meta:editing-cycles>7</meta:editing-cycles>
<meta:editing-duration>PT2H5M0S</meta:editing-duration>
<meta:document-statistic meta:page-count="3"/>
</office:meta></office:document-meta>`;
  return zip(
    [
      ["mimetype", "application/vnd.oasis.opendocument.text"],
      ["content.xml", "<office:document-content><office:body><office:text><text:p>Harbour notes for example.org.</text:p></office:text></office:body></office:document-content>"],
      ["meta.xml", meta],
    ],
    ["mimetype"]
  );
}

// ------------------------------------------------------------------ PDF

/** A PDF from numbered object bodies, with a correct cross-reference table. */
export function pdf(version: string, objects: [number, Uint8Array | string][], trailer: string): Uint8Array {
  const parts: Uint8Array[] = [latin1(`%PDF-${version}\n%\xe2\xe3\xcf\xd3\n`)];
  const offsets = new Map<number, number>();
  let at = parts[0].length;
  for (const [n, body] of objects) {
    const chunk = cat(latin1(`${n} 0 obj\n`), typeof body === "string" ? latin1(body) : body, latin1("\nendobj\n"));
    offsets.set(n, at);
    parts.push(chunk);
    at += chunk.length;
  }
  const size = Math.max(...offsets.keys()) + 1;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let n = 1; n < size; n++) xref += offsets.has(n) ? `${String(offsets.get(n)).padStart(10, "0")} 00000 n \n` : "0000000000 00000 f \n";
  parts.push(latin1(`${xref}trailer\n<< /Size ${size} ${trailer} >>\nstartxref\n${at}\n%%EOF\n`));
  return cat(...parts);
}

export function pdfStream(dict: string, data: Uint8Array): Uint8Array {
  return cat(latin1(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, latin1("\nendstream"));
}

/** A PDF 1.5 whose Info dictionary sits in a compressed object stream. */
export function objStmPdf(): Uint8Array {
  const inner: [number, string][] = [
    [5, "<< /Title (Harbour \\(draft\\)) /Author <FEFF00440061006E00690065006C00200048006100720074> /Creator (Example Writer) /Producer (Example PDF Library 2.0) /CreationDate (D:20230504091500+02'00') /ModDate (D:20240201163000Z) >>"],
    [6, "<< /Type /Pages /Kids [ 7 0 R ] /Count 4 >>"],
  ];
  let head = "";
  let body = "";
  for (const [n, text] of inner) {
    head += `${n} ${body.length} `;
    body += `${text}\n`;
  }
  const packed = zlibStored(latin1(head + body));
  return pdf(
    "1.5",
    [
      [1, "<< /Type /Catalog /Pages 6 0 R >>"],
      [7, "<< /Type /Page /Parent 6 0 R /MediaBox [0 0 612 792] >>"],
      [4, pdfStream(`/Type /ObjStm /N ${inner.length} /First ${head.length} /Filter /FlateDecode`, packed)],
    ],
    "/Root 1 0 R /Info 5 0 R"
  );
}

/** A PDF laid out the way office suites write one: a plain Info dictionary and a compressed XMP stream. */
export async function reportPdf(): Promise<Uint8Array> {
  const xmp = `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<pdf:Producer>Example PDF Library 2.0</pdf:Producer><pdf:Keywords>harbour</pdf:Keywords>
<xmp:CreatorTool>ExampleOffice Writer</xmp:CreatorTool><xmp:CreateDate>2023-05-04T09:15:00Z</xmp:CreateDate>
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Quarterly harbour report</rdf:li></rdf:Alt></dc:title>
<dc:creator><rdf:Seq><rdf:li>Daniel Hart</rdf:li></rdf:Seq></dc:creator>
</rdf:Description></rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
  const page = await deflate(latin1("BT /F1 12 Tf 72 720 Td (Harbour notes) Tj ET"), "deflate");
  return pdf(
    "1.7",
    [
      [1, "<< /Type /Catalog /Pages 2 0 R /Metadata 5 0 R >>"],
      [2, "<< /Type /Pages /Kids [ 3 0 R ] /Count 1 >>"],
      [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>"],
      [4, pdfStream("/Filter /FlateDecode", page)],
      [5, pdfStream("/Type /Metadata /Subtype /XML /Filter /FlateDecode", await deflate(utf8(xmp), "deflate"))],
      [6, "<< /Title (Quarterly harbour report) /Author (Daniel Hart) /Subject (Boats & tides) /Creator (ExampleOffice Writer) /CreationDate (D:20230504091500Z) >>"],
    ],
    "/Root 1 0 R /Info 6 0 R"
  );
}

// ------------------------------------------------------------------ Compound File (doc, xls, ppt)

type Prop = [id: number, value: string | number | Date | { minutes: number } | { i2: number }];

const FILETIME_EPOCH = 11644473600000;

/** An OLE property set stream with one section. Strings use code page 1252 unless `codepage` says otherwise. */
export function propertySet(props: Prop[], codepage = 1252): Uint8Array {
  const values: number[][] = [];
  const all: Prop[] = [[1, { i2: codepage }], ...props];
  for (const [, v] of all) {
    if (typeof v === "string") {
      const bytes = codepage === 65001 ? [...utf8(v), 0] : [...latin1(v), 0];
      const pad = (4 - (bytes.length % 4)) % 4;
      values.push([...u32le(0x1e), ...u32le(bytes.length), ...bytes, ...Array(pad).fill(0)]);
    } else if (typeof v === "number") values.push([...u32le(3), ...u32le(v)]);
    else if (v instanceof Date || "minutes" in v) {
      const ticks = BigInt(v instanceof Date ? v.getTime() + FILETIME_EPOCH : v.minutes * 60000) * 10000n;
      values.push([...u32le(0x40), ...u32le(Number(ticks & 0xffffffffn)), ...u32le(Number(ticks >> 32n))]);
    } else values.push([...u32le(2), ...u16le(v.i2), 0, 0]);
  }
  const index: number[] = [];
  let off = 8 + all.length * 8;
  all.forEach(([id], i) => {
    index.push(...u32le(id), ...u32le(off));
    off += values[i].length;
  });
  const section = cat(u32le(off), u32le(all.length), index, ...values);
  const fmtid = Array(16).fill(0x11);
  return cat(u16le(0xfffe), u16le(0), u32le(0x00020006), Array(16).fill(0), u32le(1), fmtid, u32le(48), section);
}

/**
 * An OLE2 compound file (version 3, 512-byte sectors). Streams under 4096 bytes go into the mini
 * stream, as Office writes them; larger ones get sectors of their own.
 */
export function compoundFile(streams: [string, Uint8Array][]): Uint8Array {
  const S = 512;
  const END = 0xfffffffe;
  const FREE = 0xffffffff;
  const pad = (b: Uint8Array, n: number) => cat(b, new Uint8Array((n - (b.length % n)) % n));
  const small = streams.filter(([, d]) => d.length < 4096);
  const big = streams.filter(([, d]) => d.length >= 4096);

  const mini: Uint8Array[] = [];
  const miniFat: number[] = [];
  const miniStart = new Map<string, number>();
  for (const [name, data] of small) {
    const count = Math.max(1, Math.ceil(data.length / 64));
    miniStart.set(name, miniFat.length);
    for (let i = 0; i < count; i++) miniFat.push(i === count - 1 ? END : miniFat.length + 1);
    mini.push(pad(data.length ? data : new Uint8Array(64), 64));
  }
  const miniStream = cat(...mini);
  const sectorsOf = (n: number) => Math.max(1, Math.ceil(n / S));

  // layout: FAT, directory, mini FAT, mini stream, then each large stream
  const dirEntries = 1 + streams.length;
  const plan: [string, number][] = [
    ["dir", sectorsOf(dirEntries * 128)],
    ["minifat", sectorsOf(miniFat.length * 4)],
    ["mini", sectorsOf(miniStream.length)],
    ...big.map(([name, d]): [string, number] => [`big:${name}`, sectorsOf(d.length)]),
  ];
  const fatSectors = 1;
  const start = new Map<string, number>();
  const fat: number[] = [0xfffffffd];
  let next = fatSectors;
  for (const [key, count] of plan) {
    start.set(key, next);
    for (let i = 0; i < count; i++) fat.push(i === count - 1 ? END : next + i + 1);
    next += count;
  }
  if (fat.length > S / 4) throw new Error("test file too large for one FAT sector");
  while (fat.length < S / 4) fat.push(FREE);

  const entry = (name: string, type: number, child: number, right: number, startSector: number, size: number) => {
    const e = new Uint8Array(128);
    const dv = new DataView(e.buffer);
    Array.from(name).forEach((c, i) => dv.setUint16(i * 2, c.charCodeAt(0), true));
    dv.setUint16(0x40, (name.length + 1) * 2, true);
    e[0x42] = type;
    e[0x43] = 1;
    dv.setUint32(0x44, FREE, true);
    dv.setUint32(0x48, right, true);
    dv.setUint32(0x4c, child, true);
    dv.setUint32(0x74, startSector, true);
    dv.setUint32(0x78, size, true);
    return e;
  };
  const dir = [entry("Root Entry", 5, streams.length ? 1 : FREE, FREE, miniStream.length ? start.get("mini")! : END, miniStream.length)];
  streams.forEach(([name, data], i) => {
    const right = i + 2 <= streams.length ? i + 2 : FREE;
    const at = data.length < 4096 ? miniStart.get(name)! : start.get(`big:${name}`)!;
    dir.push(entry(name, 2, FREE, right, at, data.length));
  });

  const header = new Uint8Array(512);
  const hv = new DataView(header.buffer);
  header.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  hv.setUint16(0x18, 0x3e, true);
  hv.setUint16(0x1a, 3, true);
  hv.setUint16(0x1c, 0xfffe, true);
  hv.setUint16(0x1e, 9, true);
  hv.setUint16(0x20, 6, true);
  hv.setUint32(0x2c, fatSectors, true);
  hv.setUint32(0x30, start.get("dir")!, true);
  hv.setUint32(0x38, 4096, true);
  hv.setUint32(0x3c, miniFat.length ? start.get("minifat")! : END, true);
  hv.setUint32(0x40, sectorsOf(miniFat.length * 4), true);
  hv.setUint32(0x44, END, true);
  for (let i = 0; i < 109; i++) hv.setUint32(0x4c + i * 4, i === 0 ? 0 : FREE, true);

  const fatBytes = cat(...fat.map((v) => u32le(v)));
  const miniFatBytes = cat(...miniFat.map((v) => u32le(v)), ...Array((S / 4 - (miniFat.length % (S / 4))) % (S / 4)).fill(u32le(FREE)));
  return cat(
    header,
    fatBytes,
    pad(cat(...dir), S),
    pad(miniFatBytes.length ? miniFatBytes : new Uint8Array(S), S),
    pad(miniStream.length ? miniStream : new Uint8Array(S), S),
    ...big.map(([, d]) => pad(d, S))
  );
}

/** A Word 97-2003 document's metadata streams, with a body stream big enough to need its own sectors. */
export function reportDoc(opts: { bigSummary?: boolean } = {}): Uint8Array {
  const summary = propertySet([
    [2, "Quarterly harbour report"],
    [3, "Boats & tides"],
    [4, "Daniel Hart"],
    [5, "harbour"],
    [7, "Normal.dot"],
    [8, "Example Editor Person"],
    [9, "7"],
    [10, { minutes: 125 }],
    [12, new Date(Date.UTC(2023, 4, 4, 9, 15))],
    [13, new Date(Date.UTC(2024, 1, 1, 16, 30))],
    [14, 3],
    [18, "ExampleOffice/1.0"],
  ]);
  const docSummary = propertySet([
    [0x0e, "Example Manager"],
    [0x0f, "Example Harbour Ltd"],
  ]);
  return compoundFile([
    ["WordDocument", new Uint8Array(4608).fill(0x20)],
    ["\u0005SummaryInformation", opts.bigSummary ? cat(summary, new Uint8Array(4200 - summary.length)) : summary],
    ["\u0005DocumentSummaryInformation", docSummary],
  ]);
}
