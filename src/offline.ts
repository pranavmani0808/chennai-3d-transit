import { parts } from "./street/tiles.ts";

/** What the trip planner needs, for a visitor who has only looked at the map. */
const MORE = ["transit.json", "places.json", "stops.json"];

/** Let the browser keep what was opened, for the next visit without internet. `base` is the folder of our data. */
export function keepForOffline(base: string): void {
  if (!import.meta.env.PROD || !navigator.serviceWorker) return;
  const link = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).then(async () => {
    const { active } = await navigator.serviceWorker.ready;
    // Their code is small, and their screens are what people need on the way.
    await Promise.all([import("./ui/bus.ts"), import("./ui/door.ts"), import("./ui/lifts.ts")]);
    const here = (url: string) => new URL(url, location.href).href;
    const loaded = performance.getEntriesByType("resource").map((r) => r.name).filter((u) => u.startsWith(location.origin) && !u.includes(".pmtiles"));
    active?.postMessage({ urls: [...new Set([here(import.meta.env.BASE_URL), ...loaded])], parts: parts.map(([url, range]) => [here(url), range]) });
    // Slow and paid-for connections are left alone: there the planner is kept once it is used.
    if (link && !link.saveData && link.effectiveType === "4g") setTimeout(() => active?.postMessage({ urls: MORE.map((f) => here(base + f)), parts: [] }), 20_000);
  }).catch((e) => console.warn(e));
}
