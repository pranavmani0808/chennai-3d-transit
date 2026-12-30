"""Rebuild everything in public/data (downloads Overture first if it is not cached)."""
import build_city
import build_future
import build_future_city
import build_lines
import build_metro
import build_near
import build_paths
import build_places
import build_transit
import build_water
import fetch_overture
from geo import CACHE

if __name__ == "__main__":
    if not (CACHE / "overture-water.parquet").exists():
        fetch_overture.main()
    build_metro.main()
    build_water.main()
    build_city.main()
    if (CACHE / "places/osm.json").exists():
        build_places.main()
    if (CACHE / "transit/mtc-official").exists():
        build_transit.main()
        if (CACHE / "rail/osm.json").exists() and (CACHE / "roads/osm.json").exists():
            build_lines.main()
        build_paths.main()
        if (CACHE / "stops/osm.json").exists() and (CACHE / "covers/osm.json").exists():
            build_near.main()
    # Phase 2: needs data-cache/phase2 and data-cache/south.
    if (CACHE / "phase2/osm.json").exists() and (CACHE / "south").exists():
        build_future.main()
        build_future_city.main()
