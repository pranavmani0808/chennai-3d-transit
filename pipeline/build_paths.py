"""How each bus goes along the roads, and the local trains' timetable on its own, for the street map.

public/data/ways/<bus number>.json: {MTC's id for a variant: [x, z, dx, dz…] in half metres}, so a phone fetches one bus only.
Each follows the middle of the kerb lane (see on_roads.py). Which small streets they use goes to data-cache/minor/used.json for build_near.py.
public/data/local.json: the suburban part of transit.json, which is small enough for everyone.
Run it after build_transit.py; both read MTC's official feed.
"""
import csv
import json
import math
import re
import shutil
from collections import defaultdict
from multiprocessing import get_context

from build_lines import pack, thin
from build_near import SMALL
from geo import CACHE, OUT, to_xz
from on_roads import STEP, Net

UNIT = 0.5
FEED = CACHE / "transit/mtc-official"


def share(*all):
    global NET, SHAPES, BARE
    NET, SHAPES, BARE = all


def laid(work):
    """The roads of one variant, and the line its buses drive."""
    # Between two stops the way is not known, only where they are.
    runs = NET.match(SHAPES[work], 1e9 if work in BARE else STEP)
    return runs, [p for run in runs for p in NET.drive(run)]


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
    out = OUT / "ways"
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir()
    shapes = {w: [p for _, p in sorted(shapes[f"shp_{w}"])] for works in by_name.values() for w in works if len(shapes.get(f"shp_{w}", [])) > 1}
    # MTC gives no path for some, so those go from stop to stop.
    bare = {}
    for kind, _, seq, _, _, works, *_ in transit["routes"]:
        ids = [sum(seq[: i + 1]) for i in range(len(seq))]
        bare |= {w: [tuple(transit["stops"][i][1:3]) for i in ids] for w in works if kind == 0 and w not in shapes}
    shapes |= bare
    net, used = Net(list(shapes.values())), set()
    ids = list(shapes)
    with get_context("fork").Pool(initializer=share, initargs=(net, shapes, bare)) as pool:
        matched = dict(zip(ids, pool.map(laid, ids, chunksize=20)))
    size, lost, gaps, driven, meant = 0, 0, 0, 0, 0
    for name, works in by_name.items():
        paths = {}
        for w in sorted(works):
            runs, pts = matched.get(w, ([], []))
            used |= {net.pieces[i]["way"] for run in runs for i, *_ in run if net.pieces[i]["kind"] in SMALL}
            gaps += max(0, len(runs) - 1)
            driven += sum(math.dist(a, b) for a, b in zip(pts, pts[1:]))
            meant += sum(math.dist(a, b) for a, b in zip(shapes.get(w, []), shapes.get(w, [])[1:]))
            line = pack([thin(pts, 0.25)], UNIT) if len(pts) > 1 else []
            if line:
                paths[w] = line[0]
            else:
                lost += 1
        text = json.dumps(paths, separators=(",", ":"))
        size += len(text)
        (out / f"{re.sub(r'[^A-Za-z0-9]', '_', name)}.json").write_text(text)

    (CACHE / "minor/used.json").write_text(json.dumps(sorted(used)))
    print(f"  {driven / 1000:.0f} km along the roads for {meant / 1000:.0f} km of MTC's paths, {gaps} gaps, {len(used)} small streets used")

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
