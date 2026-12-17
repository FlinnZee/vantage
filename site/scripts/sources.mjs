// Keeps src/data/sources.json (the 22 sources every count on the page comes
// from) in step with the engine's own registry.
//
//   npm run site:sources           rewrite the file from the engine
//   npm run site:sources -- --check  fail if the file and the engine differ
//
// Needs the engine's Python environment (backend/.venv, see the README), so it
// is run by hand or in a job that sets the engine up, not in the Pages build.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const backend = fileURLToPath(new URL("../../backend/", import.meta.url));
const file = new URL("../src/data/sources.json", import.meta.url);
const venv = process.platform === "win32" ? ".venv/Scripts/python.exe" : ".venv/bin/python";
const python = existsSync(join(backend, venv)) ? join(backend, venv) : process.platform === "win32" ? "python" : "python3";

const dump = [
  "import json, engine.transforms",
  "from engine.registry import REGISTRY",
  "print(json.dumps([t.info(enabled=True) for t in REGISTRY.values()]))",
].join("\n");

const engine = JSON.parse(execFileSync(python, ["-c", dump], { cwd: backend, encoding: "utf8" }));
const text = `${JSON.stringify({ sources: engine }, null, 1)}\n`;

if (process.argv.includes("--check")) {
  const site = JSON.parse(readFileSync(file, "utf8")).sources;
  const key = (s) => JSON.stringify([s.id, s.name, [...s.accepts].sort(), s.description, s.network]);
  const theirs = new Map(engine.map((s) => [s.id, key(s)]));
  const ours = new Map(site.map((s) => [s.id, key(s)]));
  const drift = [...new Set([...theirs.keys(), ...ours.keys()])].filter((id) => theirs.get(id) !== ours.get(id));
  if (drift.length) {
    console.error(`src/data/sources.json is out of step with the engine for: ${drift.join(", ")}. Run npm run site:sources.`);
    process.exit(1);
  }
  console.log(`${engine.length} sources match the engine`);
} else {
  writeFileSync(file, text);
  console.log(`${engine.length} sources written`);
}
