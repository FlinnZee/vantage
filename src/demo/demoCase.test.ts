import { describe, expect, it } from "vitest";
import { buildDemoCase } from "./demoCase";

// hosts that can never belong to a real person: reserved names (RFC 2606) and nothing else
const FICTIONAL_HOST = /(^|\.)(example|example\.com|example\.org|example\.net)$/;
// documentation address ranges (RFC 5737, RFC 3849)
const DOC_IP = /^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$|^2001:db8:/i;

describe("the demo case", () => {
  const doc = buildDemoCase("case_demo");
  const text = JSON.stringify(doc);

  it("links only to fictional hosts", () => {
    const urls = text.match(/https?:\/\/[^\s"]+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(new URL(u).hostname, u).toMatch(FICTIONAL_HOST);
  });

  it("keeps GitHub as the platform name on its fictional host", () => {
    const gh = Object.values(doc.entities).find((e) => e.label === "GitHub")!;
    expect(gh.url).toBe("https://github.example/ada-quill");
    expect(gh.props?.platform).toBe("GitHub");
  });

  it("uses documentation addresses and example mail domains only", () => {
    for (const ip of text.match(/\b\d{1,3}(\.\d{1,3}){3}\b/g) ?? []) expect(ip).toMatch(DOC_IP);
    for (const mail of text.match(/[\w.+-]+@[\w.-]+/g) ?? []) expect(mail.split("@")[1]).toMatch(FICTIONAL_HOST);
  });
});
