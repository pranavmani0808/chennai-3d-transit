import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { unpack, unpackRoads } from "../src/ui/lines.ts";

const json = (n: string) => JSON.parse(readFileSync(new URL(`../public/data/${n}`, import.meta.url), "utf8"));
const lines = unpack(json("lines.json"));
/** Copies of this project shared without MTC's bus timetable (see pipeline/without_buses.py) have nothing to check here. */
const noBuses = !lines.bus.length;

/** Metres from a point to the nearest piece of any line. */
function gap(x: number, z: number, all: number[][]): number {
  let least = Infinity;
  for (const l of all)
    for (let i = 2; i < l.length; i += 2) {
      const [ax, az, dx, dz] = [l[i - 2], l[i - 1], l[i] - l[i - 2], l[i + 1] - l[i - 1]];
      const f = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      least = Math.min(least, Math.hypot(ax + f * dx - x, az + f * dz - z));
    }
  return least;
}

test("local train tracks pass every station, all the way from Arakkonam to Gummidipoondi", () => {
  assert.ok(lines.stations.length > 95);
  for (const s of lines.stations) assert.ok(gap(s.x, s.z, lines.rail) < 250, `${s.name}: ${gap(s.x, s.z, lines.rail).toFixed(0)} m from a track`);
  assert.ok(lines.stations.filter((s) => s.major).every((s) => s.nameTa), "names seen from afar have Tamil");
});

test("bus roads pass nearly every bus stop", { skip: noBuses }, () => {
  const stops = json("transit.json").stops.filter((s: [string, number, number, number], i: number) => s[3] === 0 && i % 25 === 0);
  const far = stops.filter(([, x, z]: [string, number, number]) => gap(x, z, lines.bus) > 150);
  assert.ok(far.length < stops.length * 0.05, `${far.length} of ${stops.length} stops are away from any bus road`);
});

test("roads of every kind cover the city, and highways are the widest", () => {
  const roads = unpackRoads(json("city-roads.json"));
  assert.deepEqual([...new Set(roads.map((r) => r.kind))], [0, 1, 2]);
  const widest = [0, 1, 2].map((k) => Math.max(...roads.filter((r) => r.kind === k).map((r) => r.half)));
  assert.ok(widest[0] > widest[1] && widest[1] > widest[2]);
  // GST Road at Tambaram is a highway.
  assert.ok(gap(-8950, 13700, roads.filter((r) => r.kind === 0).flatMap((r) => r.lines)) < 150);
});

test("local train tracks have no sharp kinks", () => {
  const sharp = [];
  for (const l of lines.rail)
    for (let i = 4; i < l.length; i += 2) {
      const [a, b] = [Math.atan2(l[i - 1] - l[i - 3], l[i - 2] - l[i - 4]), Math.atan2(l[i + 1] - l[i - 1], l[i] - l[i - 2])];
      const turn = Math.abs(((((b - a) * 180) / Math.PI + 540) % 360) - 180);
      // At Arakkonam the line from the south meets the one from Chennai at a right angle.
      if (turn > 45 && Math.hypot(l[i - 2] + 57_406, l[i - 1] + 3532) > 500) sharp.push([l[i - 2], l[i - 1], Math.round(turn)]);
    }
  assert.deepEqual(sharp, []);
});
