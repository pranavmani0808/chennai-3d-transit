import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { search, type Place, type PlaceRow } from "../src/sim/door.ts";

const json = (n: string) => JSON.parse(readFileSync(new URL(`../public/data/${n}`, import.meta.url), "utf8"));
const places: Place[] = (json("places.json") as PlaceRow[]).map(([name, ta, near, x, z, rank, also]) => ({ name, nameTa: ta || null, near, x, z, rank, also }));
const find = (q: string) => search(places, q, 6)[0];

test("people find places however they spell them", () => {
  for (const [typed, name] of [["marina beach", "Marina Beach"], ["Marina", "Marina Beach"], ["T. Nagar", "Thiyagaraya Nagar"], ["t nagar", "Thiyagaraya Nagar"], ["thyagaraya nagar", "Thiyagaraya Nagar"], ["மயிலாப்பூர்", "Mylapore"], ["தி. நகர்", "Thiyagaraya Nagar"], ["மெரினா", "Marina Beach"], ["express avenue", "Express Avenue Mall"], ["tidel park", "TIDEL Park Taramani"], ["iit madras", "Indian Institute of Technology - Madras"], ["phoenix", "Phoenix Marketcity Chennai"], ["valluvarkottam", "Valluvar Kottam"], ["velacheri", "Velachery"], ["anna university", "Anna University"]])
    assert.equal(find(typed)?.name, name, typed);
  assert.deepEqual(search(places, "zzzzqq", 6), []);
  assert.deepEqual(search(places, "a", 6), []);
});
