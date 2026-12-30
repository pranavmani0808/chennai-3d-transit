import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { steps } from "../src/sim/local.ts";

const read = (f: string) => JSON.parse(readFileSync(new URL(`../public/data/near/${f}.json`, import.meta.url), "utf8"));
type Road = [lanes: number, half: number, one: number, start: number, end: number, points: number[]];
const { unit, tiles } = read("index") as { unit: number; tiles: string[] };
const squares = tiles.map((k) => read(k) as { roads: Road[]; marks: number[][]; edges: number[][] });
const roads = squares.flatMap((s) => s.roads);

test("every road that says it goes on or meets another really touches one, at the same height", () => {
  const at = new Map<string, number>();
  const ends: string[] = [];
  for (const [, , , start, end, row] of roads) {
    const p = steps<[number, number, number]>(row, 3, unit).map(([x, z, y]) => `${Math.round(x / unit)}_${Math.round(z / unit)}_${Math.round(y / unit)}`);
    for (const [k, what] of [[p[0], start], [p[p.length - 1], end]] as const) {
      at.set(k, (at.get(k) ?? 0) + 1);
      if (what) ends.push(k);
    }
  }
  const alone = ends.filter((k) => at.get(k)! < 2);
  assert.ok(ends.length > 30_000);
  assert.equal(alone.length, 0, `${alone.length} of ${ends.length}, such as ${alone.slice(0, 3)}`);
});

test("slip roads are there: Kathipara's ramps lie close to its middle", () => {
  const [x, z] = [434, 4699];
  const narrow = roads.filter(([lanes, , one, , , row]) => lanes === 1 && one && steps<[number, number, number]>(row, 3, unit).some((p) => Math.hypot(p[0] - x, p[1] - z) < 500));
  assert.ok(narrow.length >= 8, `${narrow.length}`);
});

test("crossings, signals, kerbs and flyover walls are there", () => {
  const marks = squares.flatMap((s) => s.marks);
  assert.ok(marks.filter((m) => m[5]).length > 500 && marks.filter((m) => !m[5]).length > 150);
  const edges = squares.flatMap((s) => s.edges);
  assert.ok(edges.filter((e) => e[0]).length > 300 && edges.filter((e) => !e[0]).length > 1000);
});

test("Maduravoyal's flyover is high, stands on pillars, and no road climbs too steeply", () => {
  const close = squares.flatMap((s) => (s as unknown as { pillars: number[][] }).pillars).filter(([x, z]) => Math.hypot(x + 4216, z + 1499) < 400);
  assert.ok(close.length >= 8, `${close.length}`);
  let steep = 0;
  for (const r of roads) {
    const p = steps<[number, number, number]>(r[5], 3, unit);
    for (let i = 1; i < p.length; i++) {
      const long = Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]);
      if (long > 4) steep = Math.max(steep, Math.abs(p[i][2] - p[i - 1][2]) / long);
    }
  }
  assert.ok(steep < 0.13, `${steep}`);
});
