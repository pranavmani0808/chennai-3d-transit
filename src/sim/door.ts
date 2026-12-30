export interface Place {
  name: string;
  nameTa: string | null;
  /** The part of the city it is in. */
  near: string;
  /** What else people call it. */
  also: string;
  x: number;
  z: number;
  /** Smaller is better known. */
  rank: number;
}
export type PlaceRow = [name: string, ta: string, near: string, x: number, z: number, rank: number, also: string];

/** Streets are longer than a straight line by about this much. */
const BEND = 1.3;
/** Metres a second: on foot, and in an auto through traffic. */
const WALK = 1.25;
const RIDE = 5;
/** Farther than this is not a walk (m, by street). */
export const FAR_WALK = 2000;

/** Getting to or from a station by street. */
export interface Hop {
  metres: number;
  seconds: number;
  walk: boolean;
}

type Point = { x: number; z: number };

export function hop(a: Point, b: Point): Hop {
  const metres = Math.hypot(a.x - b.x, a.z - b.z) * BEND;
  const walk = metres <= FAR_WALK;
  return { metres, seconds: metres / (walk ? WALK : RIDE), walk };
}

/** Spellings of Tamil names in English letters vary, so compare them loosely. */
export const fold = (s: string): string =>
  s.toLowerCase().normalize("NFKC").replace(/[^a-z0-9\u0B80-\u0BFF ]+/g, "").replace(/([tdbkg])h/g, "$1").replace(/zh/g, "l").replace(/ee/g, "i").replace(/oo/g, "u").replace(/w/g, "v").replace(/i?y/g, "i").replace(/([a-z])\1+/g, "$1").trim();

/** The best matches for what someone typed. */
export function search<T extends Place>(places: T[], typed: string, count: number): T[] {
  const q = fold(typed).replace(/ /g, "");
  if (q.length < 2) return [];
  const score = (p: T): number => {
    let best = Infinity;
    for (const [i, name] of [p.name, p.also, p.nameTa ?? "", `${p.name} ${p.near}`].entries()) {
      const words = fold(name).split(/ +/);
      const all = words.join("");
      if (!all) continue;
      if (all === q) best = Math.min(best, i === 3 ? 2 : -1);
      else if (all.startsWith(q)) best = Math.min(best, i === 3 ? 4 : 1);
      else {
        let at = 0;
        for (const w of words) {
          if (at && all.startsWith(q, at)) best = Math.min(best, i === 3 ? 5 : 2.5);
          at += w.length;
        }
        if (q.length > 3 && all.includes(q)) best = Math.min(best, 6);
      }
    }
    return best + p.rank * 0.8;
  };
  return places.map((p) => ({ p, s: score(p) })).filter((m) => m.s < Infinity).sort((a, b) => a.s - b.s || a.p.name.length - b.p.name.length).slice(0, count).map((m) => m.p);
}
