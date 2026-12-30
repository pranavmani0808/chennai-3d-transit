import cfg from "../../config/geo.json" with { type: "json" };

export const TILE_M = cfg.TILE_M;
const KX = cfg.M_PER_DEG_LON_EQUATOR * Math.cos((cfg.LAT0 * Math.PI) / 180);

/** Longitude and latitude to world metres: x east, z south. pipeline/geo.py reads the same constants. */
export const toXZ = (lon: number, lat: number): [number, number] => [(lon - cfg.LON0) * KX, -(lat - cfg.LAT0) * cfg.KY];

/** World metres back to longitude and latitude. */
export const toLonLat = (x: number, z: number): [number, number] => [x / KX + cfg.LON0, cfg.LAT0 - z / cfg.KY];
