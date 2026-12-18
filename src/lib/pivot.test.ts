import { describe, expect, it } from "vitest";
import type { Entity } from "../engine/types";
import { pivotLinks } from "./pivot";

const hash = (value: string, algorithm: string, label = value): Entity => ({ id: `hash:${value}`, type: "hash", value, label, source: "test", props: { algorithm, of: "favicon" } });

describe("search links for a hash", () => {
  it("offers Shodan's favicon search for an mmh3 favicon hash", () => {
    const links = pivotLinks(hash("-1234567890", "mmh3", "favicon of example.org"));
    expect(links[0]).toEqual({ label: "Shodan favicon search", url: "https://www.shodan.io/search?query=http.favicon.hash%3A-1234567890" });
    expect(links.map((l) => l.label)).toEqual(["Shodan favicon search", "Google", "Bing", "DuckDuckGo"]);
    expect(links[1].url).toContain(encodeURIComponent('"-1234567890"'));
  });

  it("leaves other hashes without it", () => {
    for (const [value, algorithm] of [
      ["d41d8cd98f00b204e9800998ecf8427e", "md5"],
      ["0123456789abcdef", "phash"],
      ["1234567890", "sha256"],
    ]) {
      expect(pivotLinks(hash(value, algorithm)).some((l) => l.url.includes("favicon"))).toBe(false);
    }
  });

  it("refuses an mmh3 value that is not a 32-bit number", () => {
    expect(pivotLinks(hash("12 OR port:22", "mmh3")).some((l) => l.url.includes("shodan"))).toBe(false);
  });
});

const wallet = (value: string): Entity => ({ id: `crypto:${value}`, type: "crypto", value, label: value, source: "test", props: {} });
const hosts = (value: string) => pivotLinks(wallet(value)).map((l) => new URL(l.url).host);

describe("explorer links for a wallet address", () => {
  it("sends each chain to its own explorers", () => {
    expect(hosts("12ZEw5Hcv1hTb6YUQJ69y1V7uhcoDz92PH")).toEqual(["mempool.space", "www.blockchain.com", "blockchair.com", "www.google.com"]);
    expect(hosts("0x1111111111111111111111111111111111111111")).toEqual(["etherscan.io", "blockchair.com", "www.google.com"]);
    expect(hosts("LLnCCHbSzfwWquEdaS5TF2Yt7uz5Qb1SZ1")).toEqual(["litecoinspace.org", "blockchair.com", "www.google.com"]);
    expect(hosts("D6hLULEGDRbk86j58t5iWmeinqM6acA16V")).toEqual(["blockchair.com", "www.google.com"]);
    expect(hosts("TBXSw8fM4jpQkGc6zZjsVABFpVN7UvXPdV")).toEqual(["tronscan.org", "www.google.com"]);
    expect(hosts("3JF3sEqM796hk5WFqA6EtmEwJQ9quALszsfJyvXNQKy3")).toEqual(["solscan.io", "explorer.solana.com", "www.google.com"]);
  });

  it("puts the chain in the Blockchair path", () => {
    const url = (v: string) => pivotLinks(wallet(v)).find((l) => l.label === "Blockchair")!.url;
    expect(url("LLnCCHbSzfwWquEdaS5TF2Yt7uz5Qb1SZ1")).toBe("https://blockchair.com/litecoin/address/LLnCCHbSzfwWquEdaS5TF2Yt7uz5Qb1SZ1");
    expect(url("D6hLULEGDRbk86j58t5iWmeinqM6acA16V")).toBe("https://blockchair.com/dogecoin/address/D6hLULEGDRbk86j58t5iWmeinqM6acA16V");
  });

  it("falls back to a Blockchair search when the chain is unknown", () => {
    expect(pivotLinks(wallet("not-an-address"))[0].url).toBe("https://blockchair.com/search?q=not-an-address");
  });
});
