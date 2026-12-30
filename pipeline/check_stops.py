"""Checks MTC's bus stops against OpenStreetMap and the roads: data-cache/stops/checked.json.

MTC's list (see build_transit.py) names and places the stops its buses call at. OpenStreetMap's bus stops were put there by people on
the spot, so a stop that is in both is confirmed. So is one of the same name among Overture's places (mostly Meta's, CDLA-Permissive-2.0),
whose spots are too rough to add or move a stop. Run stops.overpassql and roads.overpassql first; fetch_overture.py first; build_near.py uses the answer.
An older feed by Ungal Soththu does not count: four in five of its places are the same to the metre, so both copy one list.
"""
import json
import re
from collections import Counter
from difflib import SequenceMatcher

import pyarrow.parquet as pq
from shapely import LineString, Point, STRtree

from geo import CACHE, OUT, to_xz

# As near as this is the same stop, whatever it is called; as far as this it is, if the names agree (m).
SAME, NAMED, PLACE = 45, 150, 250
# Farther than this from every stop of ours, a stop on the map is one we lack (m).
LACK = 200
# A bus can't stop farther than this from a road (m).
OFF = 40
BUS = re.compile(r"\bbus\s*(stop|stand|station|terminus|depot)", re.I)
MAIN = re.compile("motorway|trunk|primary|secondary")
PLAIN = {"nagar": "ngr", "street": "st", "road": "rd", "koil": "kovil", "temple": "kovil", "stand": "", "stop": "", "bus": "", "the": "", "terminus": "", "junction": "jn"}


def plain(name):
    words = re.sub(r"[^a-z0-9 ]", " ", name.lower()).split()
    return " ".join(w for w in (PLAIN.get(w, w) for w in words) if w)


def alike(a, b):
    a, b = plain(a), plain(b)
    return bool(a and b) and (a in b or b in a or SequenceMatcher(None, a, b).ratio() > 0.75)


def main():
    load = lambda name: json.loads((CACHE / name / "osm.json").read_text())["elements"]
    ours = [(i, s[0], Point(s[1], s[2])) for i, s in enumerate(json.loads((OUT / "transit.json").read_text())["stops"]) if s[3] == 0]
    theirs = [(e["tags"].get("name:en") or e["tags"].get("name", ""), Point(to_xz(e["lon"], e["lat"])), e["tags"]) for e in load("stops") if e["type"] == "node" and e.get("tags", {}).get("highway") == "bus_stop"]
    places = [(n, Point(to_xz((b["xmin"] + b["xmax"]) / 2, (b["ymin"] + b["ymax"]) / 2))) for n, b in ((r["names"]["primary"] or "", r["bbox"]) for r in pq.read_table(CACHE / "overture-places.parquet").to_pylist()) if BUS.search(n)]
    roads = [(LineString([to_xz(p["lon"], p["lat"]) for p in e["geometry"]]), e["tags"]["highway"]) for e in load("roads") if len(e.get("geometry", [])) > 1 and e.get("tags", {}).get("highway")]
    road_tree, main_tree = STRtree([r for r, _ in roads]), STRtree([r for r, h in roads if MAIN.match(h)])
    mains = [r for r, h in roads if MAIN.match(h)]
    place_tree = STRtree([p for _, p in places])
    tree, mine = STRtree([p for _, p, _ in theirs]), STRtree([p for *_, p in ours])

    out, count = {}, {True: Counter(), False: Counter()}
    for i, name, p in ours:
        near = sorted((theirs[k][1].distance(p), k) for k in tree.query(p.buffer(NAMED)))
        match = next((k for d, k in near if alike(name, theirs[k][0])), None)
        if match is None and near and near[0][0] <= SAME:
            match = near[0][1]
        off = roads[road_tree.nearest(p)][0].distance(p)
        big = mains[main_tree.nearest(p)].distance(p) <= OFF
        state, at = "unsure", None
        if match is not None:
            state = "confirmed"
            q = theirs[match][1]
            # Ours is off the road and the one of the same name on the map is on it.
            if off > OFF and roads[road_tree.nearest(q)][0].distance(q) < min(OFF, off / 2) and alike(name, theirs[match][0]):
                state, at = "moved", [round(q.x), round(q.y)]
        elif any(alike(name, places[k][0]) and places[k][1].distance(p) <= PLACE for k in place_tree.query(p.buffer(PLACE))):
            state = "confirmed"
        count[big][state] += 1
        count[big]["off the road"] += off > OFF and state == "unsure"
        out[i] = [state, at]

    added = []
    for name, p, tags in theirs:
        if not name or ours[mine.nearest(p)][2].distance(p) <= LACK or any(q.distance(p) < 60 and n == name for n, q in added):
            continue
        added.append((name, p))
    count_added = Counter(mains[main_tree.nearest(p)].distance(p) <= OFF for _, p in added)
    (CACHE / "stops/checked.json").write_text(json.dumps({"stops": out, "added": [[n, round(p.x), round(p.y)] for n, p in added]}, ensure_ascii=False))
    for big in (True, False):
        print("main roads:" if big else "local areas:", dict(count[big]), "| only on the map:", count_added[big])


if __name__ == "__main__":
    main()
