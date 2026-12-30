import { PMTiles } from "pmtiles";

/** The street map's tiles, all in one file. Opening it takes three requests one after another, so they start while the map's own code is still on its way. */
export const tiles = new PMTiles(new URL(`${import.meta.env.BASE_URL}data/chennai.pmtiles`, location.href).href);
// Any tile makes it read the file's index. This one, all of Chennai from far off, is small.
void tiles.getZxy(8, 185, 118).catch(() => {});
