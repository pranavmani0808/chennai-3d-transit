"""Phase 2 lines that are not open yet -> public/data/future.json.

Routes: OpenStreetMap ways tagged railway=construction. Station names (English and Tamil),
order and level: Wikipedia's line articles, which cite CMRL. Positions: OpenStreetMap,
then Wikipedia's coordinates, then a bus stop or place of the same name beside the
route; the rest are spaced evenly between their neighbours and marked approximate.

Cached sources in data-cache/phase2: osm.json, roads.json (Overpass), *.wiki, coords.json.
"""
import json
import math
import re

import shapely
import shapely.ops
from shapely.ops import linemerge

from geo import CACHE, OUT, to_xz

SRC = CACHE / "phase2"
TAIL = 60
#   id, name, article, way name start, first article station, last, colour
LINES = [
    ("purple", "Purple Line", "purple", "Line 3: Madhavaram", "Madhavaram Milk Colony", "Siruseri SIPCOT II", "#a05bd6"),
    ("red", "Red Line", "red", "Line 5: Madhavaram", "Madhavaram Milk Colony", "Sholinganallur", "#e5484d"),
    ("yellow", "Yellow Line", "yellow", None, "Vadapalani", "Lighthouse", "#f2b705"),
]
# Opening stages. Reported targets, December 2026; CMRL's own page gives only "the end of 2028".
STAGES = [
    # line, first station, last station, year.month, how it is reported
    ("yellow", "Vadapalani", "Panagal Park", 2027.5, "Mid-2027", "The Times of India, 24 November 2026"),
    ("red", "Koyambedu", "Alandur", 2027.5, "Mid-2027", "The Hindu, 3 November 2026, says around March 2027; Wikipedia lists June 2027"),
    ("red", "Alandur", "Sholinganallur", 2027.75, "September 2027", "The New Indian Express, 13 November 2026, quoting CMRL; Wikipedia lists March 2028"),
    ("purple", "Nehru Nagar", "Siruseri SIPCOT II", 2028.25, "Early 2028", "Wikipedia lists March 2028; The Times of India, February 2026, says 2027"),
    ("yellow", "Panagal Park", "Lighthouse", 2029, "End of 2028", "CMRL project status, 3 December 2026"),
    ("purple", "Madhavaram Milk Colony", "Nehru Nagar", 2029, "End of 2028", "CMRL project status, 3 December 2026"),
    ("red", "Madhavaram Milk Colony", "Koyambedu", 2029, "End of 2028", "CMRL project status, 3 December 2026"),
]
# On a line that is already open.
ALSO = [{"opens": 2027.5, "when": "Mid-2027", "name": "Yellow Line", "colour": "#f2b705", "text": "The six stations that trains pass today open", "source": "The Times of India, 21 November 2026, says not before mid-2027"}]
# The same place under another name in OpenStreetMap.
ALIAS = {
    "sembiyum": ["sembiam", "sembium"], "kolathur junction": ["kolathur"], "assisi nagar": ["assissi nagar"], "manjambakkam": ["manjampakkam"],
    "madhavaram bus terminus": ["madhavaram bus terminal metro"], "retteri junction": ["retteri junction metro"], "villivakkam bus terminus": ["villivakkam bus terminus metro"],
    "thirumangalam": ["thirumangalam junction"], "virugambakkam": ["virugambakkam north"], "shastri nagar, chennai": ["shastri nagar"], "villivakkam": ["villivakkam metro"],
    "elcot": ["elcot sez", "elcot"], "okkiyampet": ["okkiyampet", "okkiyampettai"], "karapakkam": ["karapakkam"],
    "vanuvampet": ["vanuvampet", "vanuvampettai"], "kilkattalai": ["keelkattalai", "kilkattalai"], "echangadu": ["echangadu", "eachangadu", "echankadu"],
    "ptc colony": ["ptc", "ptc colony", "p.t.c."], "purasaiwakkam": ["purasawalkam", "purasaiwakkam"], "pattalam": ["pattalam"],
    "madhavaram high road": ["thabal petti"], "perambur barracks road": ["doveton"], "anna flyover": ["gemini"], "dr. radhakrishnan salai": ["ajanta"],
    "mandaiveli": ["mandaveli"], "greenways road": ["rani meyammai school"], "thiruvanmiyur": ["tiruvanmiyur"], "taramani": ["srp tools"], "nehru nagar": ["igp"],
    "semmancheri ii": ["semmancheri"], "navallur": ["navalur"], "siruseri": ["sipcot/ egatoor"], "siruseri sipcot i": ["siruseri sipcot it park"], "medavakkam i": ["medavakkam junction"],
}
# Names found only at the wrong spot, or bunched with the next station.
SPACED = {"Vanuvampet", "Mettukuppam"}


def stations(article):
    """(name, Tamil, underground) for each numbered row of the station table."""
    text = (SRC / f"{article}.wiki").read_text()
    text = text[text.index("== Stations =="):]
    text = re.sub(r"<ref.*?(</ref>|/>)", "", text, flags=re.S)
    out = []
    for row in re.split(r"\n\|-", text)[1:]:
        cells = [c.strip() for c in re.split(r"\n\||\|\|", row) if c.strip()]
        if not cells or not cells[0].isdigit() or "TBA" in row or "*''" in row:
            continue
        name = re.search(r"\{\{stl\|Chennai Metro\|([^|}]+)", cells[1])
        name = name.group(1) if name else re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]+)\]\]", r"\1", cells[1])
        out.append((name, cells[2], "Underground" in row))
    return out


def norm(s):
    return re.sub(r"\s+", " ", re.sub(r"\b(metro|station|railway|bus stop|bus stand)\b", "", s.lower())).strip(" .")


def main():
    osm = json.loads((SRC / "osm.json").read_text())["elements"]
    near = json.loads((SRC / "roads.json").read_text())["elements"]
    coords = json.loads((SRC / "coords.json").read_text())
    metro = json.loads((OUT / "metro.json").read_text())
    open_now = {}
    for l in metro["lines"]:
        for s in l["stations"]:
            open_now.setdefault(norm(s["name"]), to_xz(*s["lonlat"]))
    points = {}
    for e in osm + near:
        t = e.get("tags", {})
        if e["type"] == "node" and "name" in t:
            rank = 0 if t.get("station") == "subway" or t.get("railway") == "construction" else 1 if t.get("highway") == "bus_stop" else 2
            points.setdefault(norm(t.get("name:en", t["name"])), []).append((rank, *to_xz(e["lon"], e["lat"])))
    ways = [e for e in osm if e["type"] == "way" and e["tags"].get("railway") == "construction"]
    out = []
    for key, name, article, start, first, last, colour in LINES:
        rows = stations(article)
        if key == "yellow":
            rows = [r for r in rows if r[0] in ("Lighthouse", "Kutchery Road", "Thirumayilai", "Alwarpet", "Bharathidasan Road", "Boat Club", "Nandanam", "Panagal Park", "Kodambakkam", "Kodambakkam Powerhouse", "Vadapalani")][::-1]
            mine = [w for w in ways if "Yellow" in w["tags"]["name"] and ("Poonamallee → Light House" in w["tags"]["name"])]
        else:
            mine = [w for w in ways if w["tags"]["name"].startswith(start)]
        lines = [shapely.LineString([to_xz(p["lon"], p["lat"]) for p in w["geometry"]]) for w in mine]
        line = linemerge(lines) if len(lines) > 1 else lines[0]
        parts = [line] if line.geom_type == "LineString" else sorted(line.geoms, key=lambda g: -g.length)
        print(key, len(rows), "stations;", len(mine), "ways;", [round(p.length) for p in parts], [w["tags"]["name"][:50] for w in mine])
        route = join(parts)
        a = lookup(first, points, coords, open_now, None)
        if a and route.project(shapely.Point(a[0])) > route.length / 2:
            route = route.reverse()
        out.append((key, name, colour, rows, route, mine))
    write(out, points, coords, open_now)


def join(parts):
    """Chain pieces end to end, nearest ends first."""
    pts = list(parts[0].coords)
    rest = [list(p.coords) for p in parts[1:]]
    while rest:
        best = min(((math.dist(pts[e], r[f]), e, f, i) for i, r in enumerate(rest) for e in (0, -1) for f in (0, -1)))
        gap, e, f, i = best
        r = rest.pop(i)
        if gap > 2500:
            print("  left out a piece", round(gap), "m away")
            continue
        if gap > 5:
            print("  gap of", round(gap), "m")
        if e == -1:
            pts += r if f == 0 else r[::-1]
        else:
            pts = (r if f == -1 else r[::-1]) + pts
    return shapely.remove_repeated_points(shapely.LineString(pts), 1)


def lookup(name, points, coords, open_now, route):
    """Position and whether it is only approximate."""
    n = norm(name)
    names = [n, *map(norm, ALIAS.get(name.lower(), []))]
    found = [(p[0], p[1:]) for k in names for p in points.get(k, [])]
    if n in open_now:
        found.append((-1, tuple(open_now[n])))
    c = coords.get(f"{name} metro station")
    if c:
        found.append((0.5, to_xz(*c)))
    if route is not None:
        found = [f for f in found if route.distance(shapely.Point(f[1])) < (450 if f[0] <= 0.5 else 350)]
    if not found:
        return None
    r, p = min(found, key=lambda f: (f[0], route.distance(shapely.Point(f[1])) if route is not None else 0))
    return p, r > 0.5


def level(route, d, others):
    """Viaduct level needed at d: one above any line already there."""
    p = route.interpolate(d)
    top = 0
    for ls, runs in others:
        if ls.distance(p) < 22:
            x = ls.project(p)
            top = max([top, *(l for a, b, k, l in runs if a <= x <= b and k == "elevated")])
    return top + 1


def write(lines, points, coords, open_now):
    metro = json.loads((OUT / "metro.json").read_text())
    others = [(shapely.LineString(l["points"]), l["runs"]) for l in metro["lines"]]
    done = []
    # The Purple Line first: the Red Line passes over it at Sholinganallur.
    for key, name, colour, rows, route, mine in lines:
        print("==", key, round(route.length))
        got = [lookup(r[0], points, coords, open_now, route) if r[0] not in SPACED else None for r in rows]
        at = [[route.project(shapely.Point(g[0])), g[1]] if g else None for g in got]
        if at[-1] is None:
            at[-1] = [route.length - TAIL, True]
        for i, x in enumerate(at):
            if x is None:
                a = i - 1
                b = next(j for j in range(i, len(at)) if at[j])
                at[i] = [at[a][0] + (at[b][0] - at[a][0]) / (b - a), True]
        for (r, x, y) in zip(rows[1:], at, at[1:]):
            assert y[0] - x[0] > 300, (r[0], x, y)
        tunnels = [shapely.LineString([to_xz(p["lon"], p["lat"]) for p in w["geometry"]]) for w in mine if w["tags"].get("tunnel") == "yes"]
        lo, hi = max(0, at[0][0] - TAIL), min(route.length, at[-1][0] + TAIL)
        if key == "yellow":
            lo = 262  # the open line's own track runs this far past Vadapalani
        kinds = []
        step = 10
        for k in range(int((hi - lo) / step) + 1):
            p = route.interpolate(lo + k * step)
            under = any(t.distance(p) < 3 for t in tunnels)
            kinds.append(("underground", -1) if under else ("elevated", level(route, lo + k * step, others)))
        if key == "yellow":
            kinds[:30] = [("elevated", 2) if k[0] == "elevated" else k for k in kinds[:30]]
        # Rise early and come down late, so ramps stay clear of the line below. Hold short dips between crossings.
        reach = 45
        lifted = [k if k[0] != "elevated" else ("elevated", max(q[1] for q in kinds[max(0, i - reach): i + reach + 1] if q[0] == "elevated")) for i, k in enumerate(kinds)]
        runs = []
        for i, k in enumerate(lifted):
            if runs and tuple(runs[-1][2:]) == k:
                runs[-1][1] = (i + 1) * step
            else:
                runs.append([i * step, (i + 1) * step, *k])
        runs[-1][1] = 1e6
        cut = shapely.ops.substring(route, lo, hi)
        stations = []
        for (n, ta, under), (d, approx) in zip(rows, at):
            if key == "yellow" and n == "Vadapalani":
                continue
            stations.append({"id": f"{key}:{re.sub(r'[^a-z0-9]+', '-', n.split(',')[0].lower()).strip('-')}", "name": n.split(",")[0], "nameTa": ta, "d": round(d - lo, 1), "stop": True, "approx": approx, "underground": under})
        place = {n: d - lo for (n, _, _), (d, _) in zip(rows, at)}
        sections = [{"a": round(max(0, place[a])) if place[a] > 100 else 0, "b": round(place[b]) if b != rows[-1][0] else round(hi - lo), "from": a, "to": b, "opens": opens, "when": when, "source": source} for l, a, b, opens, when, source in STAGES if l == key]
        sections.sort(key=lambda x: x["a"])
        for s in stations:
            # A station opens with the first section that reaches it.
            s["opens"] = min(x["opens"] for x in sections if x["a"] - 1 <= s["d"] <= x["b"] + 1)
        done.append({"id": key, "name": name, "colour": colour, "headway": 0, "points": [[round(x, 1), round(z, 1)] for x, z in shapely.simplify(cut, 0.3).coords], "runs": [[round(a), round(b), k, l] for a, b, k, l in runs], "stations": stations, "sections": sections})
        others.append((cut, runs))
        print("  ", runs, sections)
        for s in stations:
            print("  ", s["name"], round(s["d"]), "U" if s["underground"] else "E", "approx" if s["approx"] else "", s["opens"])
    (OUT / "future.json").write_text(json.dumps({"source": "Routes © OpenStreetMap contributors (ODbL). Station lists: Wikipedia (CC BY-SA)", "checked": "28 December 2026", "also": ALSO, "lines": done}, ensure_ascii=False, separators=(",", ":")))


if __name__ == "__main__":
    main()
