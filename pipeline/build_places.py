"""Places to travel between, from OpenStreetMap: public/data/places.json.

The two .overpassql files here are the queries; save their answers as data-cache/places/osm.json and named.json.
"""
import json
import math
import re

from geo import CACHE, OUT, to_xz

# How well known each kind is: smaller comes first in the list.
KINDS = [("natural", {"beach": 0}), ("place", {"suburb": 0, "town": 0, "quarter": 1, "neighbourhood": 1, "village": 2, "locality": 2}),
         ("tourism", {"attraction": 0, "museum": 1, "zoo": 0, "theme_park": 0, "aquarium": 1, "gallery": 2}), ("shop", {"mall": 0}),
         ("aeroway", {"terminal": 0}), ("amenity", {"bus_station": 1, "university": 1, "college": 2, "hospital": 2, "theatre": 2, "cinema": 2, "marketplace": 1, "courthouse": 1, "place_of_worship": 1, "townhall": 1}),
         ("leisure", {"stadium": 1, "park": 3}), ("railway", {"station": 1, "halt": 1}), ("historic", {"monument": 1, "memorial": 2, "building": 2, "castle": 1, "city_gate": 2, "manor": 2}),
         ("landuse", {"commercial": 1, "retail": 1}), ("office", {"it": 2})]
# What people call them, where the map's own name differs.
ALSO = {"Thiyagaraya Nagar": "T Nagar தி நகர்", "Marina Beach": "மெரினா கடற்கரை", "Chennai Mofussil Bus Terminus": "CMBT Koyambedu bus stand", "Indian Institute of Technology - Madras": "IIT Madras", "TIDEL Park Taramani": "Tidel Park"}
# Tamil names the map lacks.
TAMIL = {"Thiyagaraya Nagar": "தியாகராய நகர்"}
SKIP = re.compile(r"clinic|pharmac|dental|\blab|scan|police|^shop|canteen|swimming|playground|play ground|parking|high speed", re.I)
KEEP_LIBRARIES = {"Anna Centenary Library", "Connemara Public Library"}


def main():
    raw = [e for f in ("osm", "named") for e in json.loads((CACHE / f"places/{f}.json").read_text())["elements"]]
    metro = json.loads((OUT / "metro.json").read_text())
    stations = [to_xz(*s["lonlat"]) for line in metro["lines"] for s in line["stations"] if s["stop"]]
    found = []
    for e in raw:
        t = e["tags"]
        name = (t.get("name:en") or t["name"]).strip()
        rank = next((kinds[t[k]] for k, kinds in KINDS if t.get(k) in kinds), None)
        if name in KEEP_LIBRARIES:
            rank = 1
        # Metro stations come from the app's own list; a plain area of land is only worth a name when it is well known.
        if rank is None or t.get("station") == "subway" or SKIP.search(name) or not re.search("[A-Za-z]", name):
            continue
        if t.get("landuse") in ("commercial", "retail") and "wikidata" not in t:
            continue
        if t.get("railway") in ("station", "halt") and "station" not in name.lower():
            name += " railway station"
        at = e.get("center", e)
        x, z = to_xz(at["lon"], at["lat"])
        if min(math.hypot(x - a, z - b) for a, b in stations) > 15000:
            continue
        found.append({"name": name, "ta": t.get("name:ta") or TAMIL.get(name, ""), "x": round(x), "z": round(z), "rank": rank - ("wikidata" in t), "area": t.get("place") in ("suburb", "town", "village")})
    found.sort(key=lambda p: (p["rank"], p["name"]))
    areas = [p for p in found if p["area"]]
    out = []
    for p in found:
        # The same place is often drawn twice.
        if any(q["name"].lower() == p["name"].lower() and math.hypot(q["x"] - p["x"], q["z"] - p["z"]) < 1500 for q in out):
            continue
        near = min(areas, key=lambda a: math.hypot(a["x"] - p["x"], a["z"] - p["z"]))
        p["near"] = "" if near["name"].lower() in p["name"].lower() else near["name"]
        out.append(p)
    rows = [[p["name"], p["ta"], p["near"], p["x"], p["z"], p["rank"], ALSO.get(p["name"], "")] for p in out]
    missing = set(ALSO) - {r[0] for r in rows}
    assert not missing, missing
    (OUT / "places.json").write_text(json.dumps(rows, ensure_ascii=False, separators=(",", ":")))
    print(f"{len(rows)} places, {sum(1 for r in rows if r[1])} with a Tamil name")


if __name__ == "__main__":
    main()
