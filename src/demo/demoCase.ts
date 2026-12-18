// A sample case for first-time users. Every identifier here is fictional or from a
// reserved documentation range (example.com, the .example TLD, 203.0.113.0/24), so no
// link in it leads to a real profile, and the case is labelled Demo wherever it appears.

import type { CaseDoc, Edge, Entity } from "../engine/types";
import { edgeId, entityId } from "../lib/ids";
import { blankCase } from "../store/merge";

function ent(e: Omit<Entity, "id"> & { id?: string }): Entity {
  return { ...e, id: e.id ?? entityId(e.type, e.value), sources: e.sources ?? (e.source ? [e.source] : undefined) };
}

export function buildDemoCase(id: string): CaseDoc {
  const seed = ent({ type: "username", value: "ada-quill", label: "ada-quill", seed: true, depth: 0, source: "input" });
  const person = ent({
    type: "person",
    value: "https://github.example/ada-quill",
    label: "Ada Quill",
    source: "GitHub profile",
    confidence: "confirmed",
    method: "GitHub API",
    depth: 1,
    props: { company: "Northwind Labs", bio: "Maps, radios and small tools", followers: "128", public_repos: "24" },
    times: [{ label: "GitHub account created", at: "2016-03-14" }],
  });
  const gh = ent({
    type: "account",
    value: "https://github.example/ada-quill",
    label: "GitHub",
    source: "Username footprint",
    confidence: "confirmed",
    method: "GitHub API",
    url: "https://github.example/ada-quill",
    depth: 1,
    props: { platform: "GitHub", category: "Developer" },
  });
  const accounts: Entity[] = [
    ["Mastodon", "Social", "confirmed", "profile page marker", "2019-07-02"],
    ["Reddit", "Social", "likely", "profile URL answered 200", "2018-11-20"],
    ["Keybase", "Identity", "confirmed", "profile page marker", "2017-05-09"],
    ["Codeberg", "Developer", "likely", "profile URL answered 200", undefined],
    ["Chess.com", "Gaming", "likely", "profile URL answered 200", "2020-04-11"],
    ["Strava", "Fitness", "likely", "profile URL answered 200", "2021-06-01"],
  ].map(([platform, cat, conf, method, created]) =>
    ent({
      type: "account",
      value: `https://${String(platform).toLowerCase().replace(/[^a-z]/g, "")}.example/ada-quill`,
      label: String(platform),
      source: "Username footprint",
      confidence: conf as Entity["confidence"],
      method: String(method),
      depth: 1,
      props: { platform: String(platform), category: String(cat) },
      times: created ? [{ label: `${platform} account created`, at: String(created) }] : undefined,
    })
  );
  const email = ent({
    type: "email",
    value: "ada.quill@example.com",
    label: "ada.quill@example.com",
    source: "GitHub commits",
    confidence: "confirmed",
    method: "public commit metadata",
    depth: 2,
  });
  const breach = ent({
    type: "breach",
    value: "ExampleShop",
    label: "ExampleShop",
    source: "XposedOrNot",
    confidence: "confirmed",
    method: "breach index",
    depth: 2,
    props: { exposed: "email, name, password hash" },
    findings: [{ label: "Breached in", value: "ExampleShop (2021)", severity: "high", source: "XposedOrNot" }],
    times: [{ label: "ExampleShop breach", at: "2021-09-17" }],
  });
  const domain = ent({
    type: "domain",
    value: "quill.example",
    label: "quill.example",
    source: "GitHub profile",
    confidence: "confirmed",
    method: "profile website field",
    depth: 1,
    findings: [{ label: "No DMARC record", value: "mail from this domain can be spoofed", severity: "medium", source: "Mail security" }],
    times: [
      { label: "Domain registered", at: "2015-02-03" },
      { label: "First archived snapshot", at: "2015-06-22" },
    ],
  });
  const ip = ent({
    type: "ip",
    value: "203.0.113.42",
    label: "203.0.113.42",
    source: "DNS",
    confidence: "confirmed",
    method: "A record",
    depth: 2,
    geo: { lat: 52.52, lon: 13.405, label: "Berlin, Germany", precision: "city" },
  });
  const service = ent({
    type: "service",
    value: "203.0.113.42 services",
    label: "3 open ports",
    source: "Shodan InternetDB",
    confidence: "confirmed",
    method: "InternetDB scan data",
    depth: 2,
    props: { ports: "22, 80, 443", server: "nginx 1.18" },
    findings: [
      { label: "Open ports", value: "22, 80, 443", severity: "medium", source: "Shodan" },
      { label: "Possible vulnerability (version based)", value: "CVE-2023-38408", severity: "high", source: "Shodan" },
    ],
  });
  const org = ent({ type: "org", value: "Northwind Labs", label: "Northwind Labs", source: "GitHub profile", confidence: "confirmed", method: "profile company field", depth: 1 });
  const berlin = ent({
    type: "location",
    value: "Berlin, Germany",
    label: "Berlin, Germany",
    source: "GitHub profile",
    confidence: "likely",
    method: "profile location field",
    depth: 1,
    geo: { lat: 52.52, lon: 13.405, label: "Berlin, Germany", precision: "city" },
  });
  const photo = ent({
    type: "location",
    value: "6.9271,79.8612",
    label: "Photo GPS: Colombo",
    source: "EXIF",
    confidence: "confirmed",
    method: "GPS tags in an image",
    depth: 1,
    geo: { lat: 6.9271, lon: 79.8612, label: "Colombo, Sri Lanka", precision: "exact" },
    findings: [{ label: "GPS position in image", value: "6.92710, 79.86120", severity: "high", source: "EXIF" }],
    times: [{ label: "Photo taken", at: "2024-08-03T17:42:00" }],
  });
  const handle2 = ent({ type: "username", value: "adaquill", label: "adaquill", source: "Name permutations", confidence: "unverified", method: "built from the full name", depth: 2 });

  const entities = [seed, person, gh, ...accounts, email, breach, domain, ip, service, org, berlin, photo, handle2];
  const link = (a: Entity, b: Entity, label: string): Edge => ({ id: edgeId(a.id, b.id), source: a.id, target: b.id, label });
  const edges: Edge[] = [
    link(seed, gh, "account"),
    ...accounts.map((a) => link(seed, a, "account")),
    link(gh, person, "identity"),
    link(gh, email, "commit email"),
    link(email, breach, "breached in"),
    link(person, org, "works at"),
    link(person, berlin, "location"),
    link(gh, domain, "website"),
    link(domain, ip, "resolves to"),
    link(ip, service, "exposure"),
    link(person, handle2, "name variant"),
    link(seed, photo, "photo"),
  ];

  const doc = blankCase(id, "Demo: ada-quill");
  const now = Date.now();
  return {
    ...doc,
    demo: true,
    seedId: seed.id,
    entities: Object.fromEntries(entities.map((e) => [e.id, e])),
    edges: Object.fromEntries(edges.map((e) => [e.id, e])),
    notes: {
      note_demo: {
        id: "note_demo",
        text: "Same handle on six platforms. The commit email ties GitHub to a 2021 breach. Check whether the Colombo photo is hers.",
        x: 520,
        y: -260,
        createdAt: now,
      },
    },
    // newest first, the order the store keeps the log in
    activity: [
      { id: "a_demo_5", at: now - 40_000, kind: "image", text: "Added beach.jpg and pinned its GPS position" },
      { id: "a_demo_4", at: now - 50_000, kind: "expand", text: "Expanded quill.example" },
      { id: "a_demo_3", at: now - 54_000, kind: "source", text: "GitHub profile returned 5", state: "done", count: 5, ms: 640 },
      { id: "a_demo_2", at: now - 55_000, kind: "source", text: "Username footprint returned 7", state: "done", count: 7, ms: 4120 },
      { id: "a_demo_1", at: now - 60_000, kind: "run", text: "Searched ada-quill" },
    ],
  };
}
