"""How each bus goes along the roads, and the local trains' timetable on its own, for the street map.

public/data/paths/<bus number>.json: {MTC's id for a variant: [x, z, dx, dz…] in 5 m units}, so a phone fetches one bus only.
public/data/local.json: the suburban part of transit.json, which is small enough for everyone.
Run it after build_transit.py; both read MTC's official feed.
"""
import csv
import json
import re
import shutil
from collections import defaultdict

from build_lines import pack, thin
from geo import CACHE, OUT, to_xz

UNIT = 5
FEED = CACHE / "transit/mtc-official"


def main():
    transit = json.loads((OUT / "transit.json").read_text())
    shapes = defaultdict(list)
    with open(FEED / "shapes.txt", encoding="utf-8-sig") as f:
        for r in csv.DictReader(f):
            shapes[r["shape_id"]].append((int(r["shape_pt_sequence"]), to_xz(float(r["shape_pt_lon"]), float(r["shape_pt_lat"]))))
    by_name = defaultdict(set)
    for r in transit["routes"]:
        if r[0] == 0:
            by_name[r[1]].update(r[5])
    out = OUT / "paths"
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir()
    size, lost = 0, 0
    for name, works in by_name.items():
        paths = {}
        for w in sorted(works):
            pts = [p for _, p in sorted(shapes.get(f"shp_{w}", []))]
            line = pack([thin(pts, 4)], UNIT) if len(pts) > 1 else []
            if line:
                paths[w] = line[0]
            else:
                lost += 1
        text = json.dumps(paths, separators=(",", ":"))
        size += len(text)
        (out / f"{re.sub(r'[^A-Za-z0-9]', '_', name)}.json").write_text(text)

    # Only the stops the trains use, numbered afresh.
    index, stops, routes = {}, [], []
    for kind, name, seq, mins, leaves, *_ in transit["routes"]:
        if kind != 1:
            continue
        at, ids = 0, []
        for step in seq:
            at += step
            if at not in index:
                index[at] = len(stops)
                stops.append(transit["stops"][at][:3])
            ids.append(index[at])
        routes.append([ids, mins, leaves])
    (OUT / "local.json").write_text(json.dumps({"stops": stops, "routes": routes}, ensure_ascii=False, separators=(",", ":")))
    print(f"{len(by_name)} buses, {size // 1024} KB of paths, {lost} variants without one; {len(routes)} train runs, {len(stops)} stations")


if __name__ == "__main__":
    main()
