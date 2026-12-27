"""City tiles, whole-city boxes and roads -> public/data/.

Buildings: chennai-metro-3d's OpenStreetMap footprints first; its invented
infill is dropped and replaced by real Overture footprints that do not touch an
OSM one. Kept within 1 km of a line, clear of the track and the stations.

  tiles/{tx}_{tz}.bin  CMW1 tiles (see vendor tileFormat.ts), gzip
  city-{m}.bin         every building as an oriented box, one file per distance from a line, gzip.
                       Bytes are stored column by column, which packs far smaller. Record: i32 east dm, i32 north dm, u16 w dm, u16 l dm, u8 angle, u8 height m, u8 class
  roads.bin            simplified streets for the distant view, gzip
  traffic.json         main roads chained for the traffic simulation
"""
import gzip
import json
import math
import shutil
import struct
from collections import defaultdict

import numpy as np
import pyarrow.parquet as pq
import shapely
from shapely import STRtree

from build_metro import CM3D, upstream_to_lonlat
from geo import CACHE, OUT, TILE_M, to_xz

NEAR = 1000  # metres from a line
TRACK_CLEAR = 8
STATION_SIDE, STATION_ALONG = 27, 95  # zone each side of the track, and along it
MAGIC = 0x31574D43
PROCEDURAL = 1
TANK = 2
KIND = {"commercial": 1, "retail": 1, "office": 2, "industrial": 3, "warehouse": 3, "religious": 4, "temple": 4,
        "church": 4, "mosque": 4, "education": 5, "medical": 5, "civic": 5, "government": 5, "school": 5, "hospital": 5}
# Floors by building kind and footprint, where the data has neither height nor floors.
SMALL, MEDIUM = 90, 350


def read_tile(path):
    b = gzip.decompress(path.read_bytes())
    magic, tx, tz, nb, nr, na, nt = struct.unpack_from("<IhhIIII", b, 0)
    assert magic == MAGIC, path
    o = 24
    org = np.array([tx * 1000, tz * 1000], float)

    def ring(n):
        nonlocal o
        a = np.frombuffer(b, "<i2", n * 2, o).reshape(-1, 2) / 10 + org
        o += n * 4
        return a

    out = {"b": [], "r": [], "a": [], "t": []}
    for _ in range(nb):
        kind, colour, h, front, flags, floors, n = struct.unpack_from("<BBHHBBH", b, o)
        o += 10
        out["b"].append((kind, colour, h, front, flags, floors, ring(n)))
    for _ in range(nr):
        cls, w, flags, layer, n = struct.unpack_from("<BBBBH", b, o)
        o += 6
        line = ring(n)
        hs = None
        if flags & 2:
            hs = np.frombuffer(b, "u1", n, o)
            o += n
        out["r"].append((cls, w, flags, layer, line, hs))
    for _ in range(na):
        kind, _, n = struct.unpack_from("<BBH", b, o)
        o += 4
        out["a"].append((kind, ring(n)))
    for _ in range(nt):
        t, x, z = struct.unpack_from("<Bhh", b, o)
        o += 5
        out["t"].append((t, x / 10 + org[0], z / 10 + org[1]))
    return out


def station_zones(metro):
    zones = []
    for line in metro["lines"]:
        ls = shapely.LineString(line["points"])
        for s in line["stations"]:
            a, b = (ls.interpolate(s["d"] + k * STATION_ALONG / 2) for k in (-1, 1))
            zones.append(shapely.LineString([a, b]).buffer(STATION_SIDE, cap_style="flat"))
    return zones


def overture(near):
    t = pq.read_table(CACHE / "overture-buildings.parquet", columns=["geometry", "height", "num_floors", "subtype", "class"])
    g = shapely.from_wkb(t["geometry"].to_numpy(zero_copy_only=False))
    g = shapely.transform(g, lambda p: np.column_stack(to_xz(p[:, 0], p[:, 1])))
    big = shapely.get_type_id(g) == 6
    g[big] = [max(m.geoms, key=lambda p: p.area) for m in g[big]]
    keep = shapely.intersects(near, shapely.centroid(g)) & (shapely.area(g) > 12)
    cols = [np.array(t[c].to_pylist(), dtype=object)[keep] for c in ("height", "num_floors", "subtype", "class")]
    return g[keep], cols


def estimate(area, kind, rnd):
    floors = 1 + (rnd > 0.45) if area < SMALL else 2 + int(rnd * 2.4) if area < MEDIUM else 3 + int(rnd * 3.6)
    if kind == 2:
        floors += 3
    if kind == 3:
        return 7 + rnd * 4, 1
    return floors * 3.3 + 1, floors


def gz(path, data):
    path.write_bytes(gzip.compress(data, 9, mtime=0))


def main():
    metro = json.loads((OUT / "metro.json").read_text())
    origin = json.loads((CM3D / "src/data/network.json").read_text())["meta"]["origin"]
    conv = lambda p: np.column_stack(to_xz(*upstream_to_lonlat(p[:, 0], p[:, 1], origin)))
    lines = shapely.MultiLineString([l["points"] for l in metro["lines"]])
    near = lines.buffer(NEAR)
    shapely.prepare(near)
    zones = station_zones(metro)
    clear = shapely.union_all([lines.buffer(TRACK_CLEAR), *zones])
    shapely.prepare(clear)

    src = {"b": [], "r": [], "a": [], "t": []}
    for f in sorted((CM3D / "public/world/tiles").glob("*.bin")):
        for k, v in read_tile(f).items():
            src[k] += v
    palette = json.loads((CM3D / "public/world/index.json").read_text())["palette"]

    # Buildings: OSM, then Overture where OSM has none.
    osm = [b for b in src["b"] if not b[4] & PROCEDURAL]
    polys = shapely.make_valid(np.array([shapely.Polygon(conv(b[6])) for b in osm]))
    ok = (shapely.get_type_id(polys) == 3) & shapely.intersects(near, shapely.centroid(polys))
    recs = [(b[0], b[1], b[2] / 10, b[4] & TANK, b[5]) for b, k in zip(osm, ok) if k]
    polys = polys[ok]
    ov, (height, floors, sub, cls) = overture(near)
    hit = np.unique(STRtree(polys).query(ov, predicate="intersects")[0])
    fresh = np.setdiff1d(np.arange(len(ov)), hit)
    print(f"OSM {len(polys)}, Overture {len(ov)}, of which new {len(fresh)}")
    rng = np.random.default_rng(600001)
    area = shapely.area(ov)
    tones = [i for i, c in enumerate(palette) if min(int(c[j:j + 2], 16) for j in (1, 3, 5)) > 150]
    for i in fresh:
        r = rng.random(3)
        kind = KIND.get(cls[i], KIND.get(sub[i], 0))
        h, fl = estimate(area[i], kind, r[0])
        if floors[i]:
            fl = int(floors[i])
            h = fl * 3.3 + 1
        if height[i]:
            h = float(height[i])
        recs.append((kind, tones[int(r[1] * len(tones))], min(h, 250.0), TANK if kind == 0 and r[2] < 0.3 else 0, min(int(fl), 255)))
    polys = np.concatenate([polys, ov[fresh]])
    polys = shapely.simplify(polys, 0.6)
    ok = ~shapely.intersects(clear, polys) & ~shapely.is_empty(polys) & (shapely.get_type_id(polys) == 3)
    polys, recs = polys[ok], [r for r, k in zip(recs, ok) if k]
    polys = shapely.orient_polygons(polys) if hasattr(shapely, "orient_polygons") else polys

    # Roads, water, parks and trees near the lines.
    wide = lines.buffer(NEAR + 300)
    shapely.prepare(wide)
    roads = []
    for c, w, fl, layer, line, hs in src["r"]:
        p = conv(line)
        if shapely.intersects_xy(wide, *p[len(p) // 2]):
            roads.append((c, w, fl, layer, p, hs))
    areas = [(k, conv(r)) for k, r in src["a"]]
    trees = np.array([(t, x, z) for t, x, z in src["t"]])
    trees[:, 1:] = conv(trees[:, 1:])
    trees = trees[~shapely.intersects_xy(clear.buffer(4), trees[:, 1], trees[:, 2]) & shapely.intersects_xy(wide, trees[:, 1], trees[:, 2])]

    # Shops face a main road within 16 m of their nearest wall.
    main_roads = [shapely.LineString(r[4]) for r in roads if r[0] <= 3 and len(r[4]) > 1]
    pairs, dist = STRtree(main_roads).query_nearest(polys, max_distance=16, return_distance=True, all_matches=False)
    road_of = dict(zip(pairs[0], pairs[1]))

    tiles = defaultdict(lambda: {"b": [], "r": [], "a": [], "t": []})
    tile = lambda x, z: tiles[(math.floor(x / TILE_M), math.floor(z / TILE_M))]
    cents = shapely.get_coordinates(shapely.centroid(polys))
    for i, (poly, (kind, colour, h, flags, fl)) in enumerate(zip(polys, recs)):
        ring = shapely.get_coordinates(poly.exterior)[:-1]
        front = 0xFFFF
        if i in road_of:
            mids = shapely.points((ring + np.roll(ring, -1, 0)) / 2)
            front = int(np.argmin(shapely.distance(mids, main_roads[road_of[i]])))
            kind = 1 if kind == 0 else kind
        tile(*cents[i])["b"].append((kind, colour, h, front, flags, fl, ring))
    for r in roads:
        tile(*r[4][len(r[4]) // 2])["r"].append(r)
    for k, r in areas:
        c = r.mean(0)
        if shapely.intersects_xy(wide, *c):
            tile(*c)["a"].append((k, r))
    for t, x, z in trees:
        tile(x, z)["t"].append((int(t), x, z))

    shutil.rmtree(OUT / "tiles", ignore_errors=True)
    (OUT / "tiles").mkdir(parents=True)
    index = []
    for (tx, tz), t in sorted(tiles.items()):
        org = np.array([tx, tz]) * TILE_M
        # Pieces are stored whole in the tile of their middle, so clamp the rare far point.
        dm = lambda p: np.clip(np.round((np.asarray(p) - org) * 10), -32768, 32767).astype("<i2").tobytes()
        out = [struct.pack("<IhhIIII", MAGIC, tx, tz, *(len(t[k]) for k in "brat"))]
        for kind, colour, h, front, flags, fl, ring in t["b"]:
            out.append(struct.pack("<BBHHBBH", kind, colour, round(h * 10), front, flags, fl, len(ring)) + dm(ring))
        for c, w, fl, layer, p, hs in t["r"]:
            out.append(struct.pack("<BBBBH", c, w, fl, layer, len(p)) + dm(p) + (hs.tobytes() if hs is not None else b""))
        for k, r in t["a"]:
            out.append(struct.pack("<BBH", k, 0, len(r)) + dm(r))
        for k, x, z in t["t"]:
            out.append(struct.pack("<B", k) + dm((x, z)))
        gz(OUT / "tiles" / f"{tx}_{tz}.bin", b"".join(out))
        index.append([tx, tz, len(t["b"])])

    # Whole-city boxes, nearest the lines first.
    away = shapely.distance(lines, polys)
    order = np.argsort(away, kind="stable")
    box = boxes(polys[order], [recs[i][2] for i in order], [recs[i][0] for i in order])
    counts = pack_boxes(box, away[order], OUT)

    far = []
    for c, w, fl, layer, p, hs in roads:
        if c <= 4:
            q = shapely.get_coordinates(shapely.simplify(shapely.LineString(p), 1.5))
            far.append(struct.pack("<BBH", c, w, len(q)) + np.round(q * 10).astype("<i4").tobytes())
    gz(OUT / "roads.bin", struct.pack("<I", len(far)) + b"".join(far))

    chains = chain_main(roads)
    (OUT / "traffic.json").write_text(json.dumps(chains, separators=(",", ":")))
    (OUT / "city.json").write_text(json.dumps({
        "source": "© OpenStreetMap contributors, Overture Maps Foundation (ODbL)",
        "overture": (CACHE / "overture-release.txt").read_text().strip(),
        "palette": palette, "tiles": index, "boxes": counts,
    }, separators=(",", ":")))
    print(f"{len(box)} buildings, {len(index)} tiles, {len(far)} streets, {len(chains)} traffic roads")


def boxes(polys, high, kinds):
    c4 = shapely.get_coordinates(shapely.oriented_envelope(polys)).reshape(-1, 5, 2)
    e1, e2 = c4[:, 1] - c4[:, 0], c4[:, 2] - c4[:, 1]
    mid = (c4[:, 0] + c4[:, 2]) / 2
    box = np.zeros(len(polys), np.dtype([("x", "<i4"), ("y", "<i4"), ("w", "<u2"), ("l", "<u2"), ("a", "u1"), ("h", "u1"), ("c", "u1")]))
    box["x"], box["y"] = np.round(mid[:, 0] * 10), np.round(-mid[:, 1] * 10)
    box["w"] = np.clip(np.round(np.hypot(*e1.T) * 10), 10, 65535)
    box["l"] = np.clip(np.round(np.hypot(*e2.T) * 10), 10, 65535)
    # Angle of the w side, anticlockwise from east, in 1/256 of a half turn.
    box["a"] = np.round((np.arctan2(-e1[:, 1], e1[:, 0]) % math.pi) / math.pi * 256).astype(int) % 256
    box["h"] = np.clip([round(h) for h in high], 2, 255)
    box["c"] = kinds
    return box


def columns(box):
    """Sorted by place and stored column by column."""
    box = box[np.lexsort((box["y"], box["x"] // 2000))]
    return np.frombuffer(box.tobytes(), "u1").reshape(-1, box.itemsize).T.tobytes()


def pack_boxes(box, away, out):
    """One file per band of distance from the lines, each sorted by place."""
    counts, a = {}, 0
    for m in (250, 500, 1000):
        b = int(np.searchsorted(away, m, "right"))
        gz(out / f"city-{m}.bin", columns(box[a:b]))
        counts[str(m)] = b - a
        a = b
    return counts


def chain_main(roads):
    """Join main-road pieces end to end; a carriageway with an opposite partner beside it is one-way."""
    parts = [(r[0], r[1] / 4, r[4], r[5] if r[5] is not None else np.zeros(len(r[4]), "u1")) for r in roads if r[0] <= 2 and len(r[4]) > 1]
    key = lambda p: (round(p[0]), round(p[1]))
    starts = defaultdict(list)
    ends = defaultdict(int)
    for i, p in enumerate(parts):
        starts[key(p[2][0])].append(i)
        ends[key(p[2][-1])] += 1
    used, chains = set(), []
    order = sorted(range(len(parts)), key=lambda i: ends[key(parts[i][2][0])] > 0)
    for i in order:
        if i in used:
            continue
        used.add(i)
        cls, width, pts, hs = parts[i]
        pts, hs = list(pts), list(hs)
        while True:
            d0 = pts[-1] - pts[-2]
            best, turn = None, 0.6  # straightest continuation, cos of the bend
            for j in starts[key(pts[-1])]:
                d1 = parts[j][2][1] - parts[j][2][0]
                cos = float(d0 @ d1) / (np.hypot(*d0) * np.hypot(*d1) or 1)
                if j not in used and cos > turn:
                    best, turn = j, cos
            if best is None:
                break
            used.add(best)
            pts += list(parts[best][2][1:])
            hs += list(parts[best][3][1:])
        ls = shapely.LineString(pts)
        if ls.length > 150:
            chains.append((cls, width, np.array(pts), hs, ls))
    tree = STRtree([c[4] for c in chains])
    out = []
    for i, (cls, width, pts, hs, ls) in enumerate(chains):
        votes = total = 0
        for f in (0.2, 0.35, 0.5, 0.65, 0.8):
            a, b = (np.array(ls.interpolate(f * ls.length + k).coords[0]) for k in (-3, 3))
            total += 1
            m = shapely.Point((a + b) / 2)
            for j in tree.query(m.buffer(26)):
                if j == i or chains[j][4].distance(m) > 26:
                    continue
                s = chains[j][4].project(m)
                c, d = (np.array(chains[j][4].interpolate(s + k).coords[0]) for k in (-3, 3))
                if float((b - a) @ (d - c)) < -25:
                    votes += 1
                    break
        raised = any(hs)
        out.append({"c": cls, "w": width, "o": int(votes * 2 > total), "p": np.round(pts, 1).ravel().tolist(),
                    **({"h": [round(h / 10, 1) for h in hs]} if raised else {})})
    return out


if __name__ == "__main__":
    main()
