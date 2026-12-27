import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { toXZ } from "../src/sim/geo.ts";
import { isFuture, readFuture } from "../src/sim/future.ts";
import { buildNetwork } from "../src/sim/network.ts";
import { decodeTile } from "../src/vendor/cm3d/three/world/tileFormat.ts";

const file = (n: string) => new URL(`../public/data/${n}`, import.meta.url);
const json = (n: string) => JSON.parse(readFileSync(file(n), "utf8"));
const metro = json("metro.json");
const city = json("city.json");
const RECORD = 15;
/** Every band's boxes, turned back from columns into records. */
const boxes = Buffer.concat(["250", "500", "1000"].map((m) => {
  const b = gunzipSync(readFileSync(file(`city-${m}.bin`)));
  const n = b.length / RECORD;
  assert.equal(n, city.boxes[m]);
  return Buffer.from(b.map((_, i) => b[(i % RECORD) * n + Math.floor(i / RECORD)]));
}));
const total = boxes.length / RECORD;

/** Distance from a point to the nearest building box, 0 inside one. */
function nearestBox(x: number, z: number): number {
  let best = Infinity;
  for (let o = 0; o < boxes.length; o += RECORD) {
    const dx = x - boxes.readInt32LE(o) / 10;
    const dn = -z - boxes.readInt32LE(o + 4) / 10;
    if (dx * dx + dn * dn > 250_000) continue;
    const a = (boxes[o + 12] / 256) * Math.PI;
    const u = Math.abs(dx * Math.cos(a) + dn * Math.sin(a)) - boxes.readUInt16LE(o + 8) / 20;
    const v = Math.abs(-dx * Math.sin(a) + dn * Math.cos(a)) - boxes.readUInt16LE(o + 10) / 20;
    best = Math.min(best, Math.hypot(Math.max(u, 0), Math.max(v, 0)));
  }
  return best;
}

test("a known building and a known station line up (no shifted city)", () => {
  // Published coordinates: the Ripon Building, and Alandur metro station.
  assert.ok(nearestBox(...toXZ(80.2716, 13.0817)) < 15, "Ripon Building");
  const [ax, az] = toXZ(80.2015, 13.0043);
  const alandur = buildNetwork(metro).byId.get("alandur")!;
  assert.equal(alandur.length, 2);
  for (const s of alandur) assert.ok(Math.hypot(s.x - ax, s.z - az) < 150, `Alandur ${s.line.id}`);
});

test("every station sits where OpenStreetMap puts it", () => {
  for (const l of buildNetwork(metro).lines)
    l.stations.forEach((s, i) => {
      const [x, z] = toXZ(...(metro.lines.find((r: { id: string }) => r.id === l.id).stations[i].lonlat as [number, number]));
      assert.ok(Math.hypot(s.x - x, s.z - z) < 30, `${s.name} off by ${Math.hypot(s.x - x, s.z - z).toFixed()} m`);
    });
});

test("lines crossing each other are at different heights", () => {
  const lines = buildNetwork(metro).lines;
  const rail = (l: number, id: string) => lines[l].stations.find((s) => s.id === id)!.rail;
  assert.ok(rail(1, "alandur") - rail(0, "alandur") >= 9);
  assert.ok(rail(2, "vadapalani") - rail(1, "vadapalani") >= 9);
});

test("city boxes and tiles hold the same buildings, all clear of the track", () => {
  assert.equal(city.tiles.reduce((n: number, t: number[]) => n + t[2], 0), total);
  const line = buildNetwork(metro).lines[0];
  for (let d = 0; d < line.alignment.length; d += 400) {
    const p = line.alignment.point(d);
    assert.ok(nearestBox(p.x, p.z) > 5, `building on the Blue Line at ${d}`);
  }
  const [tx, tz] = city.tiles[100];
  const raw = gunzipSync(readFileSync(file(`tiles/${tx}_${tz}.bin`)));
  assert.equal(decodeTile(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length) as ArrayBuffer).buildings.length, city.tiles[100][2]);
});

test("every underground station has street entrances near it", () => {
  const doors: Record<string, number[][]> = json("doors.json");
  for (const s of buildNetwork(metro).lines.flatMap((l) => l.stations).filter((s) => s.underground)) {
    const at = doors[`${s.line.id}/${s.id}`];
    assert.ok(at?.length >= 3, s.name);
    for (const [x, z] of at) assert.ok(Math.hypot(x - s.x, z - s.z) < 100, s.name);
  }
});

test("Phase 2 lines stay apart from the open network and are in order", () => {
  const f = readFuture(json("future.json"));
  const open = new Set(metro.lines.flatMap((l: { stations: { id: string }[] }) => l.stations.map((s) => s.id)));
  assert.deepEqual(f.net.lines.map((l) => l.stations.length), [48, 45, 10]);
  assert.equal(f.steps[0].at, 0);
  for (const l of f.net.lines) {
    l.stations.forEach((s, i) => {
      assert.ok(isFuture(s.id) && !open.has(s.id), s.id);
      assert.ok(i === 0 || s.d - l.stations[i - 1].d > 300, `${s.name} is too close to the one before`);
      assert.ok(f.info.get(s.id)!.opens > 2027, s.name);
      assert.ok(s.nameTa, `${s.name} has a Tamil name`);
    });
    // Sections cover the line end to end.
    const parts = f.sections.filter((s) => s.line === l);
    assert.equal(parts[0].a, 0);
    parts.slice(1).forEach((s, i) => assert.equal(s.a, parts[i].b));
    assert.ok(Math.abs(parts[parts.length - 1].b - l.alignment.length) < 20, l.name);
  }
  // Where the Red Line crosses the Purple Line it is on the level above.
  const at = (id: string) => f.net.byId.get(id)![0].rail;
  assert.ok(at("red:sholinganallur") - at("purple:sholinganallur") >= 9);
});
