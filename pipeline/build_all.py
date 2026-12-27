"""Rebuild everything in public/data (downloads Overture first if it is not cached)."""
import build_city
import build_metro
import build_water
import fetch_overture
from geo import CACHE

if __name__ == "__main__":
    if not (CACHE / "overture-water.parquet").exists():
        fetch_overture.main()
    build_metro.main()
    build_water.main()
    build_city.main()
