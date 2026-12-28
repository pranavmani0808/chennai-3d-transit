import { buildNetwork, type Line, type MetroJson, type Network, type Station } from "./network.ts";

export interface Section {
  line: Line;
  /** Distances along the line (m). */
  a: number;
  b: number;
  from: string;
  to: string;
  /** Expected opening, as a year with a fraction. */
  opens: number;
  when: string;
  source: string;
}

/** The Phase 2 lines. Kept apart from the open network, so counts, fares and trips never include them. */
export interface Future {
  net: Network;
  sections: Section[];
  /** Changes on a line that is already open. */
  also: { opens: number; when: string; name: string; colour: string; text: string; source: string }[];
  /** Slider steps; the first is today. */
  steps: { at: number; label: string }[];
  /** By station id. */
  info: Map<string, { opens: number; when: string; approx: boolean }>;
  checked: string;
}

/** What to show: the lines, opened up to `at`. */
export interface FutureShow {
  data: Future;
  at: number;
}

type RawLine = MetroJson["lines"][number];
export type FutureJson = {
  checked: string;
  also: Future["also"];
  lines: (Omit<RawLine, "stations"> & { sections: Omit<Section, "line">[]; stations: (Omit<RawLine["stations"][number], "lonlat"> & { opens: number; approx: boolean })[] })[];
};

export function readFuture(json: FutureJson): Future {
  const net = buildNetwork({ tail: 0, fares: {}, lines: json.lines as unknown as MetroJson["lines"] });
  const sections = json.lines.flatMap((l, i) => l.sections.map((s) => ({ ...s, line: net.lines[i] })));
  // The curve through the points is a little longer than the straight pieces between them.
  for (const l of net.lines) sections.filter((s) => s.line === l).at(-1)!.b = l.alignment.length;
  const steps = [{ at: 0, label: "Today" }];
  for (const s of [...sections, ...json.also].sort((a, b) => a.opens - b.opens)) if (steps[steps.length - 1].at !== s.opens) steps.push({ at: s.opens, label: s.when });
  const label = new Map(steps.map((s) => [s.at, s.label]));
  const info = new Map(json.lines.flatMap((l) => l.stations.map((s) => [s.id, { opens: s.opens, when: label.get(s.opens)!, approx: s.approx }] as const)));
  return { net, sections, also: json.also, steps, info, checked: json.checked };
}

export const loadFuture = async (base: string): Promise<Future> => {
  const res = await fetch(`${base}future.json`);
  if (!res.ok) throw new Error(`future.json: HTTP ${res.status}`);
  return readFuture((await res.json()) as FutureJson);
};

/** Ids of future stations carry their line, such as red:alandur, so they never mix with open ones. */
export const isFuture = (id: string): boolean => id.includes(":");

export const stationsOf = (f: Future): Station[] => f.net.lines.flatMap((l) => l.stations);

/** The first or last stop of a whole line. The new part of the Yellow Line starts where the open part ends. */
export const endsLine = (s: Station): boolean => s === s.line.stations[s.line.stations.length - 1] || (s.index === 0 && s.id !== "yellow:kodambakkam-powerhouse");
