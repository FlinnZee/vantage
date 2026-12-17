// Regenerates src/data/sites.json (the names and categories of the sites the
// username footprint checks) from the engine's own list. Run by hand when the
// engine's list changes, and commit the result.
import { readFileSync, writeFileSync } from "node:fs";

const sites = JSON.parse(readFileSync(new URL("../../backend/engine/data/sites.json", import.meta.url), "utf8"));
const slim = sites.map(({ name, category }) => ({ name, category }));
writeFileSync(new URL("../src/data/sites.json", import.meta.url), `${JSON.stringify(slim, null, 1)}\n`);
console.log(`${slim.length} sites written`);
