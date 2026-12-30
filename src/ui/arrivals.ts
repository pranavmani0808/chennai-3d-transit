import { coming, liveBuses, numbers, timetabled, type Coming, type LiveBus } from "../sim/bus.ts";
import type { Transit } from "../sim/plan.ts";
import { nameOf, tr } from "./lang.ts";
import { clockAt, minutes, morph } from "./ui.ts";

const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** How many buses are listed, and for how many of their numbers the live service is asked. */
const MOST = 20;
const ASKED = 6;
/** How often it is asked (ms). Buses report about once a minute. */
const EVERY = 30_000;

/** Both ends of a run, as someone waiting reads them. */
const ends = (from: string, to: string) => tr("{a} to {b}", { a: h(from), b: `<b>${h(to)}</b>` });
const when = (wait: number, now: number, how: string) => `<span class="when"><b>${minutes(wait)}</b><small>${clockAt(now + wait)}</small>${how}</span>`;

/** A local train on its way. */
export const trainRow = (from: string, to: string, wait: number, now: number) => `<li><div class="row plain"><span>${ends(from, to)}</span>${when(wait, now, `<small>${tr("Timetable")}</small>`)}</div></li>`;

/** A bus on its way, to tap for its tracking or its route. */
const busRow = (c: Coming, now: number, to: string) => `<li><button type="button" class="row" data-no="${h(c.name)}" data-id="${h(c.id ?? "")}"><i class="board">${h(c.name)}</i><span>${ends(nameOf(c.start), nameOf(c.end))}${c.reach === null ? "" : `<small>${tr("Reaches {s} at {t}", { s: h(to), t: clockAt(now + c.reach) })}</small>`}</span>${when(c.wait, now, c.age === null ? `<small>${tr("Timetable")}</small>` : `<small class="gps">${tr("Live GPS")}</small>`)}</button></li>`;

export interface Wanted {
  /** The stop someone waits at, as a place in the timetable's list. */
  stop: number;
  /** Where they want to get off, and its name. */
  to?: { stop: number; name: string };
  /** Seconds they need to get to the stop. */
  walk?: number;
  title: string;
  now(): number;
  day(): number;
  /** The clock follows the real time, so real buses make sense. */
  live(): boolean;
  /** One was tapped: its number, and its id if it is live. */
  track(name: string, id: string | null): void;
}

/** List the buses on their way to a stop in `box`, and keep the list up to date until the answer is called. */
export function arrivals(box: HTMLElement, transit: Transit, w: Wanted): () => void {
  let [gone, asked, failed] = [false, -Infinity, false];
  let timer = 0;
  let live = new Map<string, LiveBus[]>();
  /** When the live buses were read (ms). */
  let read = 0;
  const routes = numbers(transit);
  const to = w.to?.stop ?? null;
  const walk = w.walk ?? 0;
  box.onclick = (e) => {
    const { no, id } = (e.target as HTMLElement).closest<HTMLElement>("[data-no]")?.dataset ?? {};
    if (no) w.track(no, id || null);
  };
  const draw = () => {
    const now = w.now();
    // Nobody can catch one that leaves before they get there.
    const planned = timetabled(transit, w.stop, now + walk, w.day(), MOST, to).map((c) => ({ ...c, wait: c.wait + walk, reach: c.reach === null ? null : c.reach + walk }));
    // The buses have gone on since they were read.
    const since = (Date.now() - read) / 1000;
    const known = new Map([...live].map(([n, buses]) => [n, buses.map((b) => ({ ...b, age: b.age + since }))]));
    const list = coming(transit, w.stop, planned, w.live() ? known : new Map(), routes, to).filter((c) => c.wait >= walk).slice(0, MOST);
    const say = !w.live() ? tr("Live buses show only when the time is Live now.") : failed ? tr("Live buses could not load. Trying again.") : "";
    morph(box, `<h3>${w.title}</h3>${list.length ? `<p class="note">${tr("Tap a bus to track it.")}</p><ol>${list.map((c) => busRow(c, now, w.to?.name ?? "")).join("")}</ol>` : `<p>${tr("No more buses here by the timetable.")}</p>`}
      <p class="note">${say} ${tr("Live GPS is from {who}; minutes are estimates, without traffic.", { who: '<a href="https://maps.reclaim.city" target="_blank" rel="noopener">Reclaim Chennai</a>' })}</p>`);
    return planned;
  };
  const step = () => {
    if (gone) return;
    clearTimeout(timer);
    timer = window.setTimeout(step, 10_000);
    if (document.hidden || !box.offsetWidth) return;
    const planned = draw();
    if (!w.live() || performance.now() - asked < EVERY) return;
    asked = performance.now();
    const names = [...new Set(planned.map((c) => c.name))].slice(0, ASKED);
    void Promise.allSettled(names.map(async (n) => [n, await liveBuses(n)] as const)).then((answers) => {
      if (gone) return;
      const good = answers.filter((a) => a.status === "fulfilled").map((a) => a.value);
      failed = names.length > 0 && !good.length;
      if (good.length) [live, read] = [new Map(good), Date.now()];
      draw();
    });
  };
  step();
  return () => {
    gone = true;
    clearTimeout(timer);
  };
}
