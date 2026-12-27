import type { Network, Station } from "./network.ts";
import { DWELL, legTime } from "./timetable.ts";

/** Minutes allowed for walking between lines and waiting. */
const CHANGE_MIN = 6;

export interface Trip {
  fare: number;
  km: number;
  minutes: number;
  /** One leg per line ridden. */
  legs: { from: Station; to: Station; stops: number }[];
}

export function fareForKm(km: number, slabs: Network["fares"]): number {
  return (slabs.find((s) => s.upToKm === null || km <= s.upToKm) ?? slabs[slabs.length - 1]).fare;
}

/** Shortest trip by track distance between two open stations (Dijkstra; fares go by distance). */
export function planTrip(net: Network, fromId: string, toId: string): Trip | null {
  if (fromId === toId) return null;
  const dist = new Map<Station, number>();
  const prev = new Map<Station, Station>();
  const open = new Set<Station>();
  for (const s of net.byId.get(fromId) ?? []) {
    if (!s.stop) continue;
    dist.set(s, 0);
    open.add(s);
  }
  let end: Station | undefined;
  while (open.size) {
    let at!: Station;
    for (const s of open) if (!at || dist.get(s)! < dist.get(at)!) at = s;
    open.delete(at);
    if (at.id === toId) {
      end = at;
      break;
    }
    const stops = at.line.stations.filter((s) => s.stop);
    const i = stops.indexOf(at);
    const near = [stops[i - 1], stops[i + 1], ...net.byId.get(at.id)!.filter((s) => s !== at && s.stop)];
    for (const n of near) {
      if (!n) continue;
      const d = dist.get(at)! + (n.line === at.line ? Math.abs(n.d - at.d) : 0);
      if (d < (dist.get(n) ?? Infinity)) {
        dist.set(n, d);
        prev.set(n, at);
        open.add(n);
      }
    }
  }
  if (!end) return null;
  const path = [end];
  while (prev.has(path[0])) path.unshift(prev.get(path[0])!);
  const legs: Trip["legs"] = [];
  let seconds = 0;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    if (a.line !== b.line) continue;
    const leg = legs[legs.length - 1];
    if (leg && leg.to === a) {
      leg.to = b;
      leg.stops++;
      seconds += DWELL;
    } else legs.push({ from: a, to: b, stops: 1 });
    seconds += legTime(Math.abs(b.d - a.d));
  }
  const km = dist.get(end)! / 1000;
  return { fare: fareForKm(km, net.fares), km, minutes: Math.round(seconds / 60) + (legs.length - 1) * CHANGE_MIN, legs };
}
