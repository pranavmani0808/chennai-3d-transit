import type { ExpressionSpecification as Ex, LayerSpecification, StyleSpecification } from "maplibre-gl";
import type { Lang } from "../ui/lang.ts";

export const INK = "#2a3440";
/** The 3D parts show from this zoom. */
export const MODELS_FROM = 14.5;
export const LAND = "#f4f3ef";
/** Pale grounds that would shine like snow from the road: their colour there, and on the map. */
export const DUSTY: [id: string, dust: string, map: string][] = [["works", "#c6bfb1", "#ecebf0"], ["learn", "#c9c3a9", "#ebe6f3"], ["care", "#cbbfaf", "#f6e2e2"]];
const HALO = "#ffffff";
const FONT = ["Noto Sans"];
const BOLD = ["Noto Sans Bold"];

/** A size or width that grows with the zoom: zoom, value, zoom, value… */
const grow = (...stops: (number | Ex)[]): Ex => ["interpolate", ["exponential", 1.5], ["zoom"], ...stops] as unknown as Ex;
const oneOf = (key: string, ...values: string[]): Ex => ["in", ["get", key], ["literal", values]] as unknown as Ex;

/** Both names of a place, the reader's language first. */
export const bothNames = (l: Lang): Ex => {
  const [one, two] = l === "ta" ? ["ta", "name"] : ["name", "ta"];
  return ["case", ["==", ["get", "ta"], ""], ["get", "name"], ["format", ["get", one], {}, "\n", {}, ["get", two], { "font-scale": 0.92 }]] as unknown as Ex;
};

/** So many metres on the ground, for the zooms where 3D roads lie on these. */
const metres = (m: number) => [17, 18, 19, 20, 21, 22.5].flatMap((z) => [z, (m * 2 ** z) / 76_265]);
/** The 3D roads' own grey, as it looks in their light. */
const ASPHALT = "#66686c";
const SMALL = ["service", "alley", "driveway", "parking_aisle"];

/** Roads from the least to the greatest: which ones, first zoom, edge and fill, then widths by zoom. */
const ROADS: [id: string, which: Ex, from: number, edge: string, fill: string, width: number[]][] = [
  ["lane", ["all", oneOf("kind", "minor_road", "other"), oneOf("kind_detail", ...SMALL)] as Ex, 14.5, "#dddcd6", "#ffffff", [14.5, 0.6, 16, 3, ...metres(3.6)]],
  ["street", ["all", oneOf("kind", "minor_road", "other"), ["!", oneOf("kind_detail", ...SMALL)]] as Ex, 12.5, "#d8d7d1", "#ffffff", [12.5, 0.5, 14, 1.8, 16, 6, ...metres(6)]],
  ["slip", ["==", ["get", "is_link"], true] as unknown as Ex, 11, "#aab4c2", "#dbe2ec", [11, 0.5, 14, 2.6, 16, 6.5, ...metres(4.6)]],
  ["tertiary", oneOf("kind_detail", "tertiary"), 11, "#cfd1d2", "#ffffff", [11, 0.6, 13, 2, 14, 3.4, 16, 9, ...metres(7)]],
  ["secondary", oneOf("kind_detail", "secondary"), 9.5, "#bcc3cc", "#e6eaf0", [9.5, 0.6, 12, 2, 14, 4.6, 16, 10.5, ...metres(7.2)]],
  ["primary", oneOf("kind_detail", "primary"), 8, "#9dabbd", "#cbd5e3", [8, 0.6, 11, 1.9, 14, 5, 16, 11.5, ...metres(7.4)]],
  ["highway", oneOf("kind_detail", "motorway", "trunk"), 6, "#7488a4", "#a9bad2", [6, 0.8, 9, 1.9, 11, 3, 14, 6, 16, 13, ...metres(9)]],
];

function roads(): LayerSpecification[] {
  /** Each layer has one width and one colour: working them out road by road is slow on a phone. The pavement grows with the zoom. */
  const wide = (w: number[], pavement: boolean) => grow(...w.map((v, i) => (i % 2 && pavement ? v + Math.max(1.4, 1.6 * 2 ** (w[i - 1] - 17)) : v)));
  const line = (id: string, which: Ex, from: number, colour: string, close: string, width: Ex, bridge = false): LayerSpecification => ({
    id, type: "line", source: "map", "source-layer": "roads", minzoom: from,
    filter: ["all", ["!=", ["get", "kind"], "rail"], ["!=", ["get", "kind"], "aeroway"], ["==", ["to-boolean", ["get", "is_bridge"]], bridge], which] as Ex,
    layout: { "line-cap": "round", "line-join": "round" },
    // Close by, every road turns to asphalt, so that streets and 3D roads run into each other. Whole zooms, or bridges would turn at another pace.
    paint: { "line-color": ["interpolate", ["linear"], ["zoom"], 15, colour, 16, close] as unknown as Ex, "line-width": width },
  });
  return [
    // Every edge goes under every fill, so that crossings are open.
    ...ROADS.map(([id, which, from, edge, , w]) => line(`${id}-edge`, which, from, edge, "#d2d0ca", wide(w, true))),
    ...ROADS.map(([id, which, from, , fill, w]) => line(id, which, from, fill, id === "lane" ? "#8d8f93" : id === "street" ? "#7b7d81" : ASPHALT, wide(w, false))),
    // A bridge keeps its edge over the roads below it. The edge ends square, so that the road runs on into the next at both ends.
    ...ROADS.map(([id, which, from, edge, , w]) => {
      const l = line(`${id}-bridge-edge`, which, from, edge, "#d2d0ca", wide(w, true), true);
      return { ...l, layout: { ...l.layout, "line-cap": "butt" } } as LayerSpecification;
    }),
    // Close by, the flyover itself is in 3D, and this is the shade under it.
    ...ROADS.map(([id, which, from, , fill, w]) => line(`${id}-bridge`, which, from, fill, id === "lane" || id === "street" ? "#7b7d81" : "#b9b7b0", wide(w, false), true)),
  ];
}

/** Places people look for or find their way by: the colour of their dot and name, and their kinds. */
export const SIGHTS: [id: string, colour: string, kinds: string[]][] = [
  ["care", "#c0392b", ["hospital"]],
  ["learn", "#6b4fa0", ["school", "college", "university", "library"]],
  ["pray", "#a85d12", ["place_of_worship"]],
  ["green", "#2c7a3f", ["park", "garden", "beach", "stadium", "sports_centre", "zoo", "recreation_ground"]],
  ["shop", "#1f6fb2", ["supermarket", "department_store", "mall", "marketplace", "cinema", "theatre", "museum", "attraction", "hotel"]],
  ["help", "#4a5663", ["police", "post_office", "fire_station", "townhall", "fuel", "bus_station"]],
];

const area = (id: string, colour: string, kinds: string[], from = 0): LayerSpecification => ({ id, type: "fill", source: "map", "source-layer": "landuse", minzoom: from, filter: oneOf("kind", ...kinds), paint: { "fill-color": colour, "fill-antialias": false } });

/** Two lines of text in the middle of a road or beside a dot. */
const text = (size: Ex | number, font = FONT) => ({ "text-font": font, "text-size": size, "text-max-width": 9, "text-line-height": 1.15 });

/** The map under everything: our own look, on OpenStreetMap data from our own file. */
export function streetStyle(base: string, lang: Lang): StyleSpecification {
  const place = (id: string, kinds: number[], from: number, to: number, size: Ex, font: string[], colour = INK, more = {}): LayerSpecification => ({
    id, type: "symbol", source: "places", minzoom: from, maxzoom: to,
    filter: ["in", ["get", "kind"], ["literal", kinds]] as Ex,
    layout: { ...text(size, font), "text-field": bothNames(lang), "symbol-sort-key": ["get", "rank"], "text-padding": 6, ...more },
    paint: { "text-color": colour, "text-halo-color": HALO, "text-halo-width": 1.6 },
  });
  return {
    version: 8,
    light: { anchor: "map", position: [1.3, 230, 35], intensity: 0.22 },
    "font-faces": { "Noto Sans": [{ url: `${base}../NotoSansTamil-Tamil.woff2`, "unicode-range": ["U+0B80-0BFF"] }], "Noto Sans Bold": [{ url: `${base}../NotoSansTamil-Tamil.woff2`, "unicode-range": ["U+0B80-0BFF"] }] },
    sources: {
      map: { type: "vector", url: `pmtiles://${base}chennai.pmtiles`, attribution: "© OpenStreetMap" },
      places: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    },
    layers: [
      // Land, so that places still loading during a flight do not look like sea.
      { id: "ground", type: "background", paint: { "background-color": LAND } },
      { id: "land", type: "fill", source: "map", "source-layer": "earth", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": LAND } },
      area("fields", "#e3efd9", ["farmland", "farmyard", "orchard", "meadow", "scrub", "grassland"]),
      area("works", DUSTY[0][2], ["industrial", "commercial", "railway", "military", "aerodrome", "airfield"]),
      area("green", "#cbe6c3", ["park", "garden", "wood", "forest", "grass", "golf_course", "national_park", "nature_reserve", "zoo", "recreation_ground", "village_green", "cemetery"]),
      area("wet", "#cfe6dc", ["wetland"]),
      area("sand", "#f3e6c4", ["beach", "sand"]),
      area("learn", DUSTY[1][2], ["college", "university", "school"], 12),
      area("care", DUSTY[2][2], ["hospital"], 12),
      area("play", "#bfe0b8", ["pitch", "stadium", "playground"], 13),
      { id: "water", type: "fill", source: "map", "source-layer": "water", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#a5d5e8" } },
      { id: "rivers", type: "line", source: "map", "source-layer": "water", minzoom: 9, filter: ["==", ["geometry-type"], "LineString"], paint: { "line-color": "#a5d5e8", "line-width": grow(9, 0.6, 14, 2.5, 17, 8) } },
      { id: "runways", type: "line", source: "map", "source-layer": "roads", minzoom: 10, filter: ["==", ["get", "kind"], "aeroway"], paint: { "line-color": "#d3d5df", "line-width": grow(10, ["match", ["get", "kind_detail"], "runway", 2, 0.5] as unknown as Ex, 16, ["match", ["get", "kind_detail"], "runway", 42, 14] as unknown as Ex) } },
      { id: "footways", type: "line", source: "map", "source-layer": "roads", minzoom: 15, filter: ["==", ["get", "kind"], "path"], paint: { "line-color": "#c9c3b5", "line-width": 1.2, "line-dasharray": [2, 1.5] } },
      ...roads(),
      { id: "other-rails", type: "line", source: "map", "source-layer": "roads", minzoom: 12, filter: ["all", ["==", ["get", "kind"], "rail"], ["!=", ["get", "kind_detail"], "subway"]] as Ex, paint: { "line-color": "#a3a7ae", "line-width": grow(12, 0.6, 16, 2) } },
      { id: "houses", type: "fill", source: "map", "source-layer": "buildings", minzoom: 14, maxzoom: 15, filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#e4e1da" } },
      {
        id: "buildings", type: "fill-extrusion", source: "map", "source-layer": "buildings", minzoom: 15,
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: {
          "fill-extrusion-color": "#ece8df",
          // Few buildings here have a height; most without one are two floors.
          "fill-extrusion-height": ["let", "h", ["coalesce", ["get", "height"], 7], ["case", ["all", [">", ["var", "h"], 2], ["<", ["var", "h"], 200]], ["var", "h"], 7]] as unknown as Ex,
          "fill-extrusion-opacity": 0.86,
        },
      },
      {
        id: "one-way", type: "symbol", source: "map", "source-layer": "roads", minzoom: 16.4,
        filter: ["all", ["==", ["get", "oneway"], "yes"], ["!=", ["get", "kind"], "rail"], ["!=", ["get", "kind"], "path"]] as Ex,
        layout: { "symbol-placement": "line", "symbol-spacing": 170, "icon-image": "arrow", "icon-size": grow(16.4, 0.5, 19, 1.1), "icon-rotation-alignment": "map", "icon-pitch-alignment": "map", "icon-padding": 0 },
        paint: { "icon-opacity": 0.8 },
      },
      {
        id: "road-names", type: "symbol", source: "map", "source-layer": "roads", minzoom: 12.5, maxzoom: 19.4,
        filter: ["all", ["has", "name"], ["!=", ["get", "kind"], "rail"], ["any", oneOf("kind", "highway", "major_road"), [">=", ["zoom"], 15]]] as Ex,
        layout: { "symbol-placement": "line", "text-field": ["get", "name"], "text-font": FONT, "text-size": grow(12, 10, 17, 14), "text-padding": 12, "symbol-spacing": 320 },
        // Light on the dark asphalt that close views have.
        paint: { "text-color": ["step", ["zoom"], "#56616e", 16.6, "#ffffff"] as unknown as Ex, "text-halo-color": ["step", ["zoom"], HALO, 16.6, "#3a4048"] as unknown as Ex, "text-halo-width": 1.4 },
      },
      {
        id: "sights", type: "symbol", source: "map", "source-layer": "pois", minzoom: 14,
        // The file says from which zoom each place matters; one more keeps the map calm.
        filter: ["all", ["has", "name"], oneOf("kind", ...SIGHTS.flatMap(([, , k]) => k)), [">=", ["zoom"], ["get", "min_zoom"]]] as unknown as Ex,
        layout: {
          "icon-image": ["match", ["get", "kind"], ...SIGHTS.flatMap(([id, , k]) => [k, `sight-${id}`]), "sight-help"] as unknown as Ex,
          "text-field": ["get", "name"], ...text(grow(14, 10, 17, 12.5)), "text-anchor": "top", "text-offset": [0, 0.7], "text-optional": true, "text-padding": 8, "icon-padding": 6, "symbol-sort-key": ["get", "min_zoom"],
        },
        paint: { "text-color": ["match", ["get", "kind"], ...SIGHTS.flatMap(([, c, k]) => [k, c]), INK] as unknown as Ex, "text-halo-color": HALO, "text-halo-width": 1.4 },
      },
      {
        // National highways on yellow and state ones on green, as on the milestones beside them.
        id: "road-numbers", type: "symbol", source: "map", "source-layer": "roads", minzoom: 8.5,
        filter: ["all", ["has", "shield_text"], ["<=", ["length", ["get", "shield_text"]], 5], oneOf("network", "IN:NH", "IN:SH:TN"), oneOf("kind_detail", "motorway", "trunk", "primary")] as Ex,
        layout: {
          "symbol-placement": "line", "symbol-spacing": 420, "icon-image": ["match", ["get", "network"], "IN:NH", "nh", "sh"], "icon-text-fit": "both", "icon-text-fit-padding": [3, 5, 2, 5],
          "text-field": ["case", ["==", ["index-of", "SH", ["get", "shield_text"]], 0], ["slice", ["get", "shield_text"], 2], ["get", "shield_text"]], "text-font": BOLD, "text-size": 10.5, "text-rotation-alignment": "viewport", "icon-rotation-alignment": "viewport", "text-padding": 16,
        },
        paint: { "text-color": "#20262d" },
      },
      place("hamlets", [6], 13, 17, grow(13, 11, 16, 13), FONT, "#5d6873"),
      place("areas", [5], 13.2, 17, grow(13, 10.5, 16, 13), FONT, "#5d6873"),
      place("villages", [4], 11.3, 16, grow(11, 11, 15, 15), FONT, "#46515d"),
      place("suburbs", [2, 3], 11, 16, grow(11, 11.5, 15, 16), BOLD, "#46515d"),
      place("towns", [1], 8.5, 15, grow(8.5, 11.5, 13, 17), BOLD),
      place("cities", [0], 5, 14, grow(6, 13, 9, ["case", ["==", ["get", "rank"], 0], 21, 13] as unknown as Ex, 12, ["case", ["==", ["get", "rank"], 0], 30, 18] as unknown as Ex), BOLD, "#18202a"),
    ],
  };
}

/** A plate for road numbers that stretches with the number: colour above, white below, or all one colour. */
export function plate(top: string, rest: string): { image: ImageData; stretchX: [number, number][]; stretchY: [number, number][]; content: [number, number, number, number]; pixelRatio: number } {
  const c = Object.assign(document.createElement("canvas"), { width: 40, height: 40 });
  const g = c.getContext("2d")!;
  g.beginPath();
  g.roundRect(2, 2, 36, 36, 9);
  g.fillStyle = rest;
  g.fill();
  g.save();
  g.clip();
  g.fillStyle = top;
  g.fillRect(0, 0, 40, 9);
  g.restore();
  g.lineWidth = 2.5;
  g.strokeStyle = "#4a535d";
  g.stroke();
  return { image: g.getImageData(0, 0, 40, 40), stretchX: [[12, 28]], stretchY: [[14, 28]], content: [4, 8, 36, 36], pixelRatio: 2 };
}

/** A small picture for the map, drawn at twice its size (px). */
function small(size: number, draw: (g: CanvasRenderingContext2D) => void): ImageData {
  const c = Object.assign(document.createElement("canvas"), { width: size, height: size });
  const g = c.getContext("2d")!;
  draw(g);
  return g.getImageData(0, 0, size, size);
}

/** The way traffic goes, to the right. */
export const arrow = () => small(48, (g) => {
  g.strokeStyle = "#ffffff";
  g.lineWidth = 4.5;
  g.lineCap = g.lineJoin = "round";
  g.stroke(new Path2D("M6 24H40M30 14L40 24L30 34"));
});

export const disc = (colour: string) => small(28, (g) => {
  g.arc(14, 14, 9, 0, 7);
  g.fillStyle = colour;
  g.fill();
  g.lineWidth = 4;
  g.strokeStyle = "#ffffff";
  g.stroke();
});

/** A bus stop's sign: a white bus on blue. */
export function busSign(): ImageData {
  const c = document.createElement("canvas");
  c.width = c.height = 40;
  const g = c.getContext("2d")!;
  const box = (x: number, y: number, w: number, h: number, r: number, colour: string) => {
    g.fillStyle = colour;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    g.fill();
  };
  box(0, 0, 40, 40, 10, "#ffffff");
  box(3, 3, 34, 34, 8, "#1769c2");
  box(10, 9, 20, 20, 4, "#ffffff");
  box(12.5, 12, 15, 8, 1.5, "#1769c2");
  for (const x of [12, 24]) {
    box(x, 27, 4, 5, 1.5, "#ffffff");
    box(x + 0.5, 23, 3, 3, 1.5, "#1769c2");
  }
  return g.getImageData(0, 0, 40, 40);
}
