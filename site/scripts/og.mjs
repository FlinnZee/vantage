// Renders public/og.png (1200x630) from the built site's own hero: the headline,
// one line under it and the demo board in its final state. Run by hand after
// `npm run site:build`, and commit the image.
//
// Needs Playwright, which is not a project dependency. With a global install:
//   NODE_PATH=$(npm root -g) npm run site:og
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const PORT = 5126;
const server = await preview({
  configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)),
  preview: { port: PORT, strictPort: true },
});

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ bypassCSP: true, viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
  // the card is a picture of the page, so it must not depend on the release lookup
  await page.route("https://api.github.com/**", (route) => route.abort());
  await page.goto(`http://localhost:${PORT}/vantage/`, { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready);
  await page.addStyleTag({ path: fileURLToPath(new URL("og.css", import.meta.url)) });
  // a card is read at thumbnail size: the headline and one line, not the whole lead
  await page.evaluate(() => {
    const lead = document.querySelector(".hero-lead");
    if (lead) lead.textContent = "Free, open-source OSINT workbench for Windows and Linux.";
  });
  await page.waitForSelector(".hb-tile[data-label='ada-quill']");
  await page.waitForTimeout(300);
  await page.screenshot({ path: fileURLToPath(new URL("../public/og.png", import.meta.url)), clip: { x: 0, y: 0, width: 1200, height: 630 } });
  console.log("public/og.png written");
} finally {
  await browser.close();
  await new Promise((done) => server.httpServer.close(done));
}
