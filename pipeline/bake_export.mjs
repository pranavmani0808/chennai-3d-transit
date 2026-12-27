// Writes the procedural coach and station geometry for Blender: node pipeline/bake_export.mjs
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { buildNetwork } from "../src/sim/network.ts";
import { BAKED_PARTS } from "../src/render/baked.ts";
import { stationModel } from "../src/render/stations.ts";
import { coach } from "../src/render/trains.ts";

const net = buildNetwork(JSON.parse(await readFile("public/data/metro.json", "utf8")));
const models = { DMC: { coach: coach("DMC") }, TC: { coach: coach("TC") } };
for (const s of [...net.lines.flatMap((l) => l.stations), null]) {
  const [key, geo] = stationModel(s);
  models[key] ??= Object.fromEntries(BAKED_PARTS.map((p) => [p, geo[p]]));
}
await mkdir("data-cache/bake", { recursive: true });
const list = [];
for (const [model, parts] of Object.entries(models))
  for (const [part, g] of Object.entries(parts)) {
    const file = `${model}.${part}`;
    await writeFile(`data-cache/bake/${file}.bin`, new Float32Array(g.getAttribute("position").array));
    list.push({ key: file, model, count: g.getAttribute("position").count });
  }
await writeFile("data-cache/bake/list.json", JSON.stringify(list));
console.log(list.map((l) => `${l.key} ${l.count}`).join("\n"));
