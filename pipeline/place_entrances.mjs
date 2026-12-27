// Finds a clear spot by the street for each entrance of the underground stations: node pipeline/place_entrances.mjs
// Reads the finished roads, buildings and lines; writes public/data/doors.json as {"line/station": [[x, z, heading], ...]}.
import { readFile, writeFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { buildNetwork } from "../src/sim/network.ts";
import { PLATFORM_LENGTH } from "../src/render/track.ts";

const DATA = "public/data/";
const view = async (f) => {
  const raw = await readFile(DATA + f);
  const b = raw[0] === 0x1f ? gunzipSync(raw) : raw;
  return new DataView(b.buffer, b.byteOffset, b.byteLength);
};
const net = buildNetwork(JSON.parse(await readFile(`${DATA}metro.json`, "utf8")));

/** Paving round the entrance (m), from its own middle: x along the way in. */
const PAVED = [-5.6, 7.8, -3, 3];
const NEAR = 130;

const v = await view("roads.bin");
const roads = [];
for (let o = 4; o < v.byteLength; ) {
  const half = v.getUint8(o + 1) / 8;
  const n = v.getUint16(o + 2, true);
  o += 4;
  for (let i = 0; i < n - 1; i++, o += 8) roads.push([0, 4, 8, 12].map((k) => v.getInt32(o + k, true) / 10).concat(half));
  o += 8;
}
const blocks = [];
for (const band of ["250", "500", "1000"]) {
  const packed = await view(`city-${band}.bin`);
  const n = packed.byteLength / 15;
  // Stored column by column; turn it back into records.
  const c = new DataView(new ArrayBuffer(packed.byteLength));
  for (let k = 0; k < 15; k++) for (let i = 0; i < n; i++) c.setUint8(i * 15 + k, packed.getUint8(k * n + i));
  for (let i = 0; i < n * 15; i += 15)
    blocks.push({ x: c.getInt32(i, true) / 10, z: -c.getInt32(i + 4, true) / 10, w: c.getUint16(i + 8, true) / 10, l: c.getUint16(i + 10, true) / 10, a: (c.getUint8(i + 12) / 256) * Math.PI });
}

const toSegment = (x, z, [ax, az, bx, bz]) => {
  const [dx, dz] = [bx - ax, bz - az];
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(ax + dx * t - x, az + dz * t - z);
};

const doors = {};
let blocked = 0;
let moved = 0;
for (const line of net.lines)
  for (const s of line.stations.filter((s) => s.underground)) {
    const h = line.alignment.heading(s.d);
    const at = (x, z) => [s.x + Math.cos(h) * x + Math.sin(h) * z, s.z - Math.sin(h) * x + Math.cos(h) * z];
    const nearRoads = roads.filter((r) => toSegment(s.x, s.z, r) < NEAR);
    const nearBlocks = blocks.filter((b) => Math.hypot(b.x - s.x, b.z - s.z) < NEAR + 40);
    const taken = [];
    const clash = (x, z, flip) => {
      let bad = 0;
      for (let u = PAVED[0]; u <= PAVED[1] + 0.01; u += 1.34)
        for (let w = PAVED[2]; w <= PAVED[3] + 0.01; w += 1.5) {
          const [px, pz] = at(x + u * flip, z + w * flip);
          const road = nearRoads.some((r) => toSegment(px, pz, r) < r[4] + 0.8);
          const block = nearBlocks.some((b) => {
            const [dx, dz] = [px - b.x, -(pz - b.z)];
            const [cs, sn] = [Math.cos(b.a), Math.sin(b.a)];
            return Math.abs(dx * cs + dz * sn) < b.w / 2 + 0.5 && Math.abs(-dx * sn + dz * cs) < b.l / 2 + 0.5;
          });
          if (road || block) bad++;
        }
      return bad;
    };
    for (const end of [-1, 1])
      for (const side of [-1, 1]) {
        let best = null;
        for (let x = 6; x <= 70; x += 2)
          for (let z = 11; z <= 60; z += 1) {
            const cost = Math.abs(z - 19.8) + 0.5 * Math.abs(x - (PLATFORM_LENGTH / 2 - 8));
            if (best && best.bad === 0 && cost >= best.cost) continue;
            const [px, pz] = [end * x, side * z];
            if (taken.some(([a, b]) => Math.hypot(a - px, b - pz) < 16)) continue;
            const bad = clash(px, pz, end);
            if (!best || bad < best.bad || (bad === best.bad && cost < best.cost)) best = { bad, cost, px, pz };
          }
        taken.push([best.px, best.pz]);
        if (best.bad) { blocked++; continue; }
        if (best.cost > 2) moved++;
        const [wx, wz] = at(best.px, best.pz);
        (doors[`${line.id}/${s.id}`] ??= []).push([+wx.toFixed(1), +wz.toFixed(1), +(h + (end < 0 ? Math.PI : 0)).toFixed(3)]);
      }
  }
await writeFile(`${DATA}doors.json`, JSON.stringify(doors));
const n = Object.values(doors).map((d) => d.length);
console.log(`${n.reduce((a, b) => a + b, 0)} entrances at ${n.length} stations, fewest ${Math.min(...n)}; ${moved} moved, ${blocked} had no clear spot`);
