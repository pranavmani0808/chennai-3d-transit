import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { TAMIL } from "../src/ui/tamil.ts";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const HAS_TAMIL = /[\u0B80-\u0BFF]/;
/** The same in both languages, or a name. */
const SAME = /^[^A-Za-z]*$|^\d+(\.\d+)?x$|^(Overture Maps|\(ODbL\)|Protomaps|Reclaim Chennai|ChennaiGTFS|\(MIT\)|© OpenStreetMap|✕)$/;

test("everything the app says has Tamil", () => {
  const code = readdirSync(new URL("../src/ui", import.meta.url)).filter((f) => f !== "tamil.ts").map((f) => read(`src/ui/${f}`)).concat(read("src/main.ts"), read("src/scene.ts")).join("\n");
  const said = new Set<string>();
  // The first argument of tr(…), words(…) and t(…), including both arms of a choice.
  for (const m of code.matchAll(/\b(?:tr|t|words|tooSlow|toSimple)\(([^`]*?)(?:, \{|\))/g)) for (const q of m[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)) said.add(q[1]);
  for (const m of code.matchAll(/return "([A-Z][^"]*simple map[^"]*)"/g)) said.add(m[1]);
  const html = read("index.html").replace(/<!--.*?-->|<(script|noscript|title)[\s\S]*?<\/\1>/g, "").replace(/^[\s\S]*<body/, "<body");
  for (const m of html.matchAll(/>([^<]+)</g)) said.add(m[1].replace(/\s+/g, " ").trim());
  for (const m of html.matchAll(/aria-label="([^"]+)"/g)) said.add(m[1]);
  const missing = [...said].filter((s) => s && !["central", "green", "alandur", "none"].includes(s) && !SAME.test(s) && !TAMIL[s]);
  assert.deepEqual(missing, []);
  assert.ok(said.size > 150, `found ${said.size}`);
});

test("Tamil sentences keep every blank and tag of the English", () => {
  const parts = (s: string) => (s.match(/\{\w+\}|<\/?b>/g) ?? []).sort().join(" ");
  for (const [en, ta] of Object.entries(TAMIL)) {
    assert.equal(parts(ta), parts(en), en);
    if (en !== "{n} m") assert.match(ta, HAS_TAMIL, en);
  }
});

test("Phase 2 dates and lines have Tamil", () => {
  const f = JSON.parse(read("public/data/future.json"));
  for (const s of [f.checked, ...f.also.flatMap((a: { when: string; text: string }) => [a.when, a.text]), ...f.lines.flatMap((l: { name: string; sections: { when: string }[] }) => [l.name, ...l.sections.map((x) => x.when)])]) assert.ok(TAMIL[s], s);
});
