"""Lakes, rivers and the sea from Overture -> public/data/water.json (rings in whole metres)."""
import json

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import shapely

from geo import BBOX, CACHE, OUT, to_xz


def main():
    # The Phase 2 lines run south of the main download.
    files = [f for f in (CACHE / "overture-water.parquet", CACHE / "south/overture-water.parquet") if f.exists()]
    t = pa.concat_tables([pq.read_table(f, columns=["geometry", "subtype", "class"]) for f in files])
    g = shapely.from_wkb(t["geometry"].to_numpy(zero_copy_only=False))
    sub = np.array(t["subtype"].to_pylist())
    print({s: int((sub == s).sum()) for s in set(sub)})
    window = shapely.box(BBOX[0] - 0.05, BBOX[1] - 0.12, BBOX[2] + 0.05, BBOX[3] + 0.05)
    g = shapely.intersection(shapely.make_valid(g), window)
    g = shapely.transform(g, lambda p: np.column_stack(to_xz(p[:, 0], p[:, 1])))
    polys = shapely.get_parts(shapely.union_all(g[shapely.get_dimensions(g) == 2]))
    polys = shapely.simplify(polys[shapely.get_type_id(polys) == 3], 3)
    polys = polys[shapely.area(polys) > 400]
    ring = lambda r: np.round(shapely.get_coordinates(r)[:-1]).astype(int).ravel().tolist()
    out = [[ring(p.exterior), *(ring(h) for h in p.interiors if h.length > 60)] for p in polys]
    (OUT / "water.json").write_text(json.dumps(out, separators=(",", ":")))
    print(len(out), "water polygons,", round(sum(p.area for p in polys) / 1e6), "km2")


if __name__ == "__main__":
    main()
