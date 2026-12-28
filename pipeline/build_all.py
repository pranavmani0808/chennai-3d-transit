"""Rebuild everything in public/data (downloads Overture first if it is not cached)."""
import build_city
import build_future
import build_future_city
import build_metro
import build_places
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
    # Phase 2: needs data-cache/phase2 and data-cache/south.
    if (CACHE / "phase2/osm.json").exists() and (CACHE / "south").exists():
        build_future.main()
        build_future_city.main()
