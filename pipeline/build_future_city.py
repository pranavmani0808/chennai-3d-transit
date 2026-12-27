"""Buildings and streets along the Phase 2 lines, beyond what the city already has.

  city-future.bin   oriented boxes, packed like city-{m}.bin
  roads-future.bin  simplified streets, packed like roads.bin

Loaded only when someone opens "Future metro".
"""
import json
import struct

import numpy as np
import shapely

import build_city as city
from geo import CACHE, OUT, to_xz

REACH = 300
ROAD_REACH = 600
CLASS = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 2, "tertiary": 3, "residential": 4, "unclassified": 4}
WIDTH = [(20, 11), (15, 9), (12, 7.5), (8.5, 6), (6, 4.5)]


def buildings(folder, near):
    keep, cache = city.CACHE, None
    city.CACHE = folder
    try:
        cache = city.overture(near)
    finally:
        city.CACHE = keep
    return cache


def main():
    future = json.loads((OUT / "future.json").read_text())
    now = shapely.MultiLineString([l["points"] for l in json.loads((OUT / "metro.json").read_text())["lines"]])
    lines = shapely.MultiLineString([l["points"] for l in future["lines"]])
    near = lines.buffer(REACH).difference(now.buffer(city.NEAR))
    shapely.prepare(near)
    zones = [z for z, s in zip(city.station_zones(future), (s for l in future["lines"] for s in l["stations"])) if not s["underground"]]
    clear = shapely.union_all([lines.buffer(city.TRACK_CLEAR), *zones])
    shapely.prepare(clear)

    parts = [buildings(f, near) for f in (CACHE, CACHE / "south")]
    polys = np.concatenate([p[0] for p in parts])
    cols = [np.concatenate([p[1][k] for p in parts]) for k in range(4)]
    # The two downloads meet at latitude 12.90, where a building can be in both.
    _, first = np.unique(np.round(shapely.get_coordinates(shapely.centroid(polys))).astype(int), axis=0, return_index=True)
    first = first[~shapely.intersects(clear, polys[first])]
    polys, (height, floors, sub, cls) = polys[first], [c[first] for c in cols]
    rnd = np.random.default_rng(600002).random(len(polys))
    kinds = [city.KIND.get(c, city.KIND.get(s, 0)) for c, s in zip(cls, sub)]
    high = [float(h) if h else int(f) * 3.3 + 1 if f else city.estimate(a, k, r)[0] for h, f, a, k, r in zip(height, floors, shapely.area(polys), kinds, rnd)]
    city.gz(OUT / "city-future.bin", city.columns(city.boxes(polys, high, kinds)))

    wide = lines.buffer(ROAD_REACH).difference(now.buffer(city.NEAR + 300))
    shapely.prepare(wide)
    far = []
    for e in json.loads((CACHE / "phase2/roads.json").read_text())["elements"]:
        t = e.get("tags", {})
        c = CLASS.get(t.get("highway", "").removesuffix("_link"))
        if e["type"] != "way" or c is None or len(e["geometry"]) < 2:
            continue
        ls = shapely.LineString([to_xz(p["lon"], p["lat"]) for p in e["geometry"]])
        if not shapely.intersects(wide, ls.centroid):
            continue
        lanes = t.get("lanes", "")
        w = int(lanes) * 3.3 if lanes.isdigit() and 0 < int(lanes) < 11 else WIDTH[c][t.get("oneway") == "yes"]
        q = shapely.get_coordinates(shapely.simplify(ls, 1.5))
        far.append(struct.pack("<BBH", c, round(w * 4), len(q)) + np.round(q * 10).astype("<i4").tobytes())
    city.gz(OUT / "roads-future.bin", struct.pack("<I", len(far)) + b"".join(far))
    print(len(polys), "buildings,", len(far), "streets")
    for f in ("city-future.bin", "roads-future.bin"):
        print(f, (OUT / f).stat().st_size // 1024, "KB")


if __name__ == "__main__":
    main()
