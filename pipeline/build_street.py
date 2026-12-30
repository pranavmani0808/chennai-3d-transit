"""The street map: public/data/chennai.pmtiles and street-places.json.

The tiles are OpenStreetMap's, cut from a Protomaps daily build (free, no key) with the pmtiles command line tool:

    pmtiles extract https://build.protomaps.com/<yyyymmdd>.pmtiles data-cache/street/z15.pmtiles --bbox=79.55,12.55,80.60,13.62 --maxzoom=15

They hold no Tamil names, so places come from places-street.overpassql, run on an Overpass server into data-cache/street/places.json.
"""
import json
import re
import shutil

from geo import CACHE, OUT

# Kinds of place, largest first; the map shows smaller ones as it zooms in.
KINDS = ["city", "town", "suburb", "quarter", "village", "neighbourhood", "hamlet"]
TAMIL = re.compile(r"[\u0b80-\u0bff]")


def main():
    shutil.copy(CACHE / "street/z15.pmtiles", OUT / "chennai.pmtiles")
    rows = []
    for n in json.loads((CACHE / "street/places.json").read_text())["elements"]:
        t = n["tags"]
        name = t.get("name:en") or t["name"]
        ta = t.get("name:ta") or (t["name"] if TAMIL.search(t["name"]) else "")
        if TAMIL.search(name):
            continue
        people = int(re.sub(r"\D", "", t.get("population", "")) or 0)
        rows.append([name.strip(), ta.strip(), round(n["lon"], 5), round(n["lat"], 5), KINDS.index(t["place"]), people])
    rows.sort(key=lambda r: (r[4], -r[5], r[0]))
    (OUT / "street-places.json").write_text(json.dumps([r[:5] for r in rows], ensure_ascii=False, separators=(",", ":")))
    print(f"{len(rows)} places, {sum(1 for r in rows if r[1])} with Tamil names")


if __name__ == "__main__":
    main()
