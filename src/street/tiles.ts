import { FetchSource, PMTiles } from "pmtiles";

/** The parts of the file that were read, for src/offline.ts. */
export const parts: [url: string, range: string][] = [];

class Noted extends FetchSource {
  override getBytes(...[from, long, ...rest]: Parameters<FetchSource["getBytes"]>): ReturnType<FetchSource["getBytes"]> {
    if (parts.length < 200) parts.push([this.url, `bytes=${from}-${from + long - 1}`]);
    return super.getBytes(from, long, ...rest);
  }
}

/** The street map's tiles, all in one file. Opening it takes three requests one after another, so they start while the map's own code is still on its way. */
export const tiles = new PMTiles(new Noted(new URL(`${import.meta.env.BASE_URL}data/chennai.pmtiles`, location.href).href));
// Any tile makes it read the file's index. This one, all of Chennai from far off, is small.
void tiles.getZxy(8, 185, 118).catch(() => {});
