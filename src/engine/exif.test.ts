import { describe, expect, it } from "vitest";
import { exifSummary, parseExif, parseXmp, xmlField, xmpDate } from "./exif";
import { chartPng, chartWebp, harbourJpeg, tinyJpeg, XMP } from "../views/board/media/testfiles";

describe("EXIF", () => {
  for (const le of [false, true]) {
    it(`reads every field, ${le ? "little" : "big"}-endian`, () => {
      const x = parseExif(harbourJpeg(le));
      expect(x).toMatchObject({
        make: "Examplecam",
        serial: "SN-000123",
        lensSerial: "LN-998877",
        owner: "Daniel Hart",
        hostComputer: "DANIEL-LAPTOP",
        dateTime: "2024-08-03T17:42:00",
        modified: "2024-09-01T10:00:00",
        offset: "+02:00",
        lat: 51.5,
        lon: -0.125,
        altitude: 12.5,
        direction: 214.5,
        directionRef: "true",
        gpsTime: "2024-08-03T15:42:05Z",
        author: "Daniel Q.",
        keywords: "harbour; boats",
        comment: "test comment",
        copyright: "(c) Daniel Hart",
        uniqueId: "0123456789abcdef0123456789abcdef",
      });
      const thumb = tinyJpeg(8, 8);
      expect(x.thumbnail?.length).toBe(thumb.length);
      expect([x.thumbnail?.[0], x.thumbnail?.[1]]).toEqual([0xff, 0xd8]);
    });
  }

  it("takes a Uint8Array as well as an ArrayBuffer", () => {
    const b = harbourJpeg();
    const inner = new Uint8Array(b.length + 8);
    inner.set(b, 4);
    expect(parseExif(inner.subarray(4, 4 + b.length)).serial).toBe("SN-000123");
    expect(parseExif(b.buffer as ArrayBuffer).serial).toBe("SN-000123");
  });

  it("reads the XMP packet next to the EXIF", () => {
    const x = parseExif(harbourJpeg());
    expect(x.xmp).toMatchObject({ tool: "Example Photo Editor 3.1", creator: "Daniel Hart", history: ["Example Photo Editor 3.0", "Example Photo Editor 3.1"] });
    const sum = exifSummary(x);
    expect(Object.keys(sum)).toEqual([
      "Camera", "Lens", "Taken", "GPS", "Altitude", "Exposure", "Software", "Serial", "Artist", "Lens serial", "Owner", "Author",
      "Copyright", "Description", "Keywords", "Comment", "Time zone", "Modified", "Facing", "GPS time", "Image ID", "Host computer", "Edited with", "Preview",
    ]);
    expect(sum["Edited with"]).toBe("Example Photo Editor 3.1, Example Photo Editor 3.0");
  });

  it("reads PNG and WebP", () => {
    expect(parseExif(chartPng()).artist).toBe("Daniel Hart");
    expect(parseExif(chartPng()).xmp?.tool).toBe("Example Photo Editor 3.1");
    expect(parseExif(chartWebp()).software).toBe("Firmware 1.02");
    expect(parseExif(chartWebp()).xmp?.creator).toBe("Daniel Hart");
  });

  it("never throws on a cut-off or junk file", () => {
    const b = harbourJpeg();
    for (let cut = 0; cut < b.length; cut += 37) expect(() => parseExif(b.slice(0, cut))).not.toThrow();
    expect(Object.keys(parseExif(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 1])))).toEqual([]);
  });
});

describe("XMP and XML fields", () => {
  it("parses dates", () => {
    expect(xmpDate("2024-09-01T10:00:00+0200")).toBe("2024-09-01T10:00:00+02:00");
    expect(xmpDate("2024-02-31T10:00:00")).toBeUndefined();
    expect(parseXmp("<html/>")).toBeUndefined();
  });

  it("reads elements, lists and attributes", () => {
    expect(parseXmp(XMP)).toEqual({
      tool: "Example Photo Editor 3.1",
      creator: "Daniel Hart",
      modified: "2024-09-01T10:00:00+02:00",
      history: ["Example Photo Editor 3.0", "Example Photo Editor 3.1"],
    });
    const xml = `<r a:x='one &amp; two'><dc:Title>Harbour <![CDATA[<draft>]]> &#x41;&#66; &lt;3</dc:Title><dc:subject/><dc:subject>later</dc:subject>
      <dc:creator><rdf:Seq><rdf:li>Daniel</rdf:li><rdf:li/><rdf:li>Daniel</rdf:li><rdf:li>Example Clerk</rdf:li></rdf:Seq></dc:creator></r>`;
    expect(xmlField(xml, "dc:title")).toBe("Harbour <draft> AB <3");
    expect(xmlField(xml, "dc:subject")).toBe("later");
    expect(xmlField(xml, "dc:creator")).toBe("Daniel, Example Clerk");
    expect(xmlField(xml, "a:x")).toBe("one & two");
    expect(xmlField(xml, "dc:titl")).toBeUndefined();
    expect(xmlField(xml, "nothing")).toBeUndefined();
  });

  it("keeps an unclosed tag as text instead of guessing", () => {
    expect(xmlField("<a:b>x < y and <c</a:b>", "a:b")).toBe("x < y and <c");
    expect(xmlField("<a:b>keep</a:b", "a:b")).toBeUndefined();
  });
});
