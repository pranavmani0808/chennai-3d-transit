import { BUS_TYPES, busType, DEPOTS, type BusType } from "../sim/bustype.ts";
import { busFare } from "../sim/busfare.ts";
import { liveBuses, locate, nextTimes, numbers, waysOf, type LiveBus, type Place as Spot, type Way } from "../sim/bus.ts";
import type { Place } from "../sim/door.ts";
import type { Network } from "../sim/network.ts";
import type { Route, Transit } from "../sim/plan.ts";
import type { LineTimetable } from "../sim/timetable.ts";
import { field, PlaceBox } from "./door.ts";
import { nameOf, tr } from "./lang.ts";
import type { BusShow, PlanShow } from "./map.ts";
import { loadTransit, type Loaded } from "./transit.ts";
import { morph } from "./ui.ts";

/** How often to ask where the buses are (ms). They report about once a minute. */
const EVERY = 15_000;
/** Ways to go that are offered; the rest are rare short runs. */
const WAYS = 4;

const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const mins = (s: number) => tr("{n} min", { n: Math.max(1, Math.round(s / 60)) });

export interface Shows {
  now(): number;
  /** The clock follows the real time, so real buses make sense. */
  live(): boolean;
  /** Day of the week, 0 for Sunday. */
  day(): number;
  clockAt(s: number): string;
  /** The panel is open. */
  open(): boolean;
  /** The panel changed by itself to another of its parts. */
  part(name: BusPart): void;
  /** Drive this route in the game. */
  drive(route: Pick<BusShow, "name" | "work" | "stops">, look: BusType): void;
  /** Show this on the map, and fit it to the screen if asked. */
  draw(show: PlanShow, fit: boolean): void;
}

/** On the street map each of these has its own button. Elsewhere the panel shows everything together. */
export type BusPart = "find" | "track" | "fare" | "types" | "depots" | "";
const TITLES = () => ({ find: tr("Find a bus"), track: tr("Track a bus"), fare: tr("Bus fare"), types: tr("Bus types"), depots: tr("Depots"), "": tr("MTC buses") });

/** A bus's kind, on a board of the colour the bus carries. */
function board(type: BusType | null): string {
  const t = BUS_TYPES.find((x) => x.id === type);
  return `<i class="board" style="--b:${t?.board ?? "#5d646c"};--i:${t?.ink ?? "#ffffff"}">${tr(t?.name ?? "Type not given")}</i>`;
}

const count = (n: number) => n.toLocaleString("en-IN");

/** What else is known of a bus, besides its kind. */
const extras = (b: LiveBus) => b.kinds.filter((k) => !["Deluxe", "Express", "Premium", "AC", "Electric", "Small bus"].includes(k)).map((k) => tr(k));

/** An MTC bus route on the flat map: its stops, its times, and where its buses are. */
export class Buses {
  private readonly box: HTMLElement;
  private readonly transit: Transit;
  private readonly base: Loaded["base"];
  private readonly on: Shows;
  private readonly all: Map<string, Route[]>;
  private readonly choices: Place[];
  /** The numbers with the most buses a day. */
  private readonly busy: string[];
  private from!: PlaceBox;
  private name = "";
  private ways: Way[] = [];
  private way = 0;
  private live: { bus: LiveBus; spot: Spot | null }[] | null = null;
  private failed = false;
  /** When the live buses were read (ms). */
  private read = 0;
  private picked: string | null = null;
  /** The bus to track once the live ones are read. */
  private sought: string | null = null;
  private kind: BusType | "depots" | null = null;
  private timer = 0;
  private part: BusPart = "";
  /** Where the fare is from and to: places in the list of stops. */
  private trip: [number, number] | null = null;

  static async load(base: string, box: HTMLElement, net: Network, tables: LineTimetable[], on: Shows): Promise<Buses> {
    const loaded = await loadTransit(base, net, tables);
    // Let a flight that is under way draw a picture in between.
    await new Promise((done) => setTimeout(done, 0));
    return new Buses(box, loaded, on);
  }

  private constructor(box: HTMLElement, { transit, base }: Loaded, on: Shows) {
    [this.box, this.transit, this.base, this.on] = [box, transit, base, on];
    this.all = numbers(transit);
    const size = (r: Route) => r.leaves.reduce((n, l) => n + l.at.length, 0);
    this.choices = [...this.all].map(([name, routes]) => {
      const { stops } = routes.reduce((a, b) => (size(b) > size(a) ? b : a));
      const [a, z] = [transit.stops[stops[0]], transit.stops[stops[stops.length - 1]]];
      return { name, nameTa: null, near: `${a.name} – ${z.name}`, also: "", x: a.x, z: a.z, rank: 0 };
    });
    const daily = new Map([...this.all].map(([name, routes]) => [name, routes.reduce((n, r) => n + size(r), 0)]));
    this.busy = [...daily].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name]) => name);
    this.build();
    document.addEventListener("visibilitychange", () => this.ask());
  }

  /** Write everything in the current language, keeping what was chosen. */
  build(): void {
    this.box.innerHTML = `${this.choices.length ? "" : `<p class="near" id="bus-none">${tr("The bus timetable is not part of this copy of the site, so routes, stops, times and live buses are not shown.")}</p>`}<form${this.choices.length ? "" : " hidden"}>${field("bus-no", tr("Bus number"), tr("Such as 21G or 570"))}<p class="note">${tr("Choose a bus to see its route, its stops and where its buses are now.")}</p><div class="ways" role="group" aria-label="${tr("Busy routes")}">${this.busy.map((n) => `<button type="button" data-no="${h(n)}">${h(n)}</button>`).join("")}</div></form><div id="bus-way" aria-live="off"></div>`;
    const clean = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
    this.from = new PlaceBox(this.box.querySelector<HTMLElement>(".place")!, this.choices, () => this.choose(), (all, typed, n) => {
      const q = clean(typed);
      const rank = (p: Place) => (clean(p.name) === q ? 0 : clean(p.name).startsWith(q) ? 1 : clean(p.name).includes(q) ? 2 : 3);
      return q ? all.filter((p) => rank(p) < 3).sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length || a.name.localeCompare(b.name)).slice(0, n) : [];
    });
    this.box.querySelectorAll<HTMLElement>("[data-no]").forEach((b) => (b.onclick = () => {
      this.from.set(this.choices.find((c) => c.name === b.dataset.no)!);
      this.choose();
    }));
    this.box.querySelector("form")!.onsubmit = (e) => {
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur();
      this.choose();
    };
    this.$("#bus-way").onclick = (e) => {
      const { bus, way, kind } = (e.target as HTMLElement).closest<HTMLElement>("[data-bus], [data-way], [data-kind]")?.dataset ?? {};
      if (kind) {
        this.kind = kind === this.kind ? null : (kind as BusType);
        return this.draw(false);
      }
      if (way) {
        [this.way, this.picked, this.trip] = [Number(way), null, null];
        this.draw(true);
      } else if (bus === "change") {
        this.name = "";
        this.sought = null;
        this.from.set(null);
        this.show();
        this.from.focus();
      } else if (bus === "stop") {
        this.picked = null;
        this.draw(true);
      } else if (bus === "drive") this.drive();
      else if (bus) this.track(bus);
    };
    this.$("#bus-way").onchange = () => {
      this.trip = ["#fare-from", "#fare-to"].map((id) => Number(this.$<HTMLSelectElement>(id).value)) as [number, number];
      this.draw(false);
    };
    this.draw(false);
  }

  /** The panel has just opened, or changed to another part. */
  show(part = this.part as string): void {
    this.part = part as BusPart;
    if (part && part !== "track") this.picked = null;
    document.querySelector("#bus")!.scrollTop = 0;
    this.draw(true);
    this.ask();
  }

  /** Open a number at the way one of its buses goes, and track that bus as soon as it is found. */
  follow(name: string, id: string | null): void {
    const place = this.choices.find((c) => c.name === name);
    if (!place) return;
    this.from.set(place);
    this.sought = id;
    this.choose();
  }

  /** Follow one bus. */
  track(id: string): void {
    const found = this.live?.find((l) => l.bus.id === id);
    if (!found) return;
    this.picked = id;
    if (this.part && this.part !== "track") this.on.part((this.part = "track"));
    this.draw(true);
    document.querySelector("#bus")!.scrollTop = 0;
  }

  /** The route that is open, or a well-known one, in the game. */
  private drive(): void {
    const name = this.name || (this.all.has("21G") ? "21G" : this.busy[0]);
    const way = this.name ? this.ways[this.way] : waysOf(this.transit, this.all.get(name)!)[0];
    this.on.drive({ name, work: this.runOf(way)?.works[0] ?? "", stops: way.stops }, this.kind && this.kind !== "depots" ? this.kind : "deluxe");
  }

  /** The variant that stops just where this way does. */
  private runOf(way: Way): Route | undefined {
    return way.routes.find((r) => r.stops.length === way.stops.length && r.stops.every((s, i) => this.transit.stops[s] === way.stops[i]));
  }

  private $<T extends HTMLElement>(sel: string): T {
    return this.box.querySelector<T>(sel)!;
  }

  private choose(): void {
    const name = this.from.place?.name;
    if (!name) return;
    (document.activeElement as HTMLElement | null)?.blur();
    [this.name, this.way, this.live, this.picked, this.failed, this.trip] = [name, 0, null, null, false, null];
    this.ways = waysOf(this.transit, this.all.get(name)!).slice(0, WAYS);
    document.querySelector("#bus")!.scrollTop = 0;
    this.show();
  }

  /** Ask for the live buses now, and again and again while someone is looking. */
  private ask(): void {
    clearTimeout(this.timer);
    const { name } = this;
    if (!name || !this.on.open() || document.hidden) return;
    const again = () => {
      if (name !== this.name) return;
      this.draw(!!this.picked);
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => this.ask(), EVERY);
    };
    if (!this.on.live()) return again();
    liveBuses(name).then((found) => {
      if (name !== this.name) return;
      this.live = found.map((bus) => ({ bus, spot: locate(this.transit, this.all.get(name)!, bus) }));
      this.read = Date.now();
      this.failed = false;
      if (this.picked && !found.some((b) => b.id === this.picked)) this.picked = null;
      const { sought } = this;
      this.sought = null;
      if (sought) this.track(sought);
    }, (e) => {
      console.warn(e);
      if (name === this.name) this.failed = true;
    }).finally(again);
  }

  /** The buses going the chosen way, the one nearest its end first. Any we can't place are left out of the list but kept on the map. */
  private going() {
    const end = this.ways[this.way].end.name;
    return (this.live ?? []).filter((l) => l.spot && l.spot.stops[l.spot.stops.length - 1].name === end).sort((a, b) => a.spot!.eta[a.spot!.eta.length - 1] - b.spot!.eta[b.spot!.eta.length - 1]);
  }

  private draw(fit: boolean): void {
    const { part } = this;
    // These two are about all of MTC, whichever bus was chosen.
    const name = part === "types" || part === "depots" ? "" : this.name;
    document.querySelector("#bus-h")!.textContent = TITLES()[part];
    this.box.classList.toggle("found", !!name || part === "types" || part === "depots");
    if (!this.on.live()) this.live = this.picked = null;
    const tracked = this.live?.find((l) => l.bus.id === this.picked);
    const way = this.ways[this.way];
    morph(this.$("#bus-way"), !name ? this.kindsHtml() : tracked ? this.busHtml(tracked.bus, tracked.spot) : this.wayHtml(way));
    const stops = !name ? [] : (tracked?.spot?.stops ?? way.stops);
    const live = tracked ? [tracked] : name ? this.going() : [];
    const focus = tracked ? [tracked.bus, ...(tracked.spot?.stops.slice(tracked.spot.next, tracked.spot.next + 3) ?? [])] : stops.length ? stops : this.base.areas;
    const run = (r: Route) => r.arrive[r.arrive.length - 1];
    // The variant whose stops are listed.
    const shown = tracked?.spot?.route ?? (way && this.runOf(way));
    const bus = { stops, name, work: shown?.works[0] ?? "", live: live.map((l) => ({ ...l.bus, run: l.spot ? run(l.spot.route) : 0 })), read: this.read, kind: this.kind === "depots" || (part && part !== "types") ? null : this.kind, picked: this.picked, focus };
    this.on.draw({ ...this.base, from: null, to: null, journey: null, bus }, fit);
  }

  private heading(sub: string): string {
    return `<div class="ends"><h3>${tr("Bus {n}", { n: h(this.name) })}${sub}</h3><button type="button" data-bus="${sub ? "stop" : "change"}">${sub ? tr("All buses") : tr("Change")}</button></div>`;
  }

  private seen(b: LiveBus): string {
    const age = b.age + (Date.now() - this.read) / 1000;
    return age < 60 ? tr("GPS less than 1 min ago") : tr("GPS {n} min ago", { n: Math.round(age / 60) });
  }

  private wayHtml(way: Way): string {
    const { part } = this;
    const buses = this.going();
    const now = this.on.now();
    const times = nextTimes(this.transit, way, now, this.on.day());
    const status = !this.on.live() ? tr("Live buses show only when the time is Live now.") : this.live ? (buses.length ? tr(buses.length > 1 ? "{n} buses on the road now. Tap one to track it." : "1 bus on the road now. Tap it to track it.", { n: buses.length }) : tr("No live buses this way now.")) : this.failed ? tr("Live buses could not load. Trying again.") : tr("Finding the buses…");
    return `${this.heading("")}
      <div class="ways" role="group" aria-label="${tr("Which way?")}">${this.ways.map((w, i) => `<button type="button" data-way="${i}" aria-pressed="${i === this.way}">${tr("To {s}", { s: h(nameOf(w.end)) })}</button>`).join("")}</div>
      ${part === "fare" ? this.fareHtml(way) : ""}
      ${part === "find" || part === "fare" ? "" : `<p class="kind" role="status">${status}${this.live && this.failed ? ` ${tr("Live buses could not load. Trying again.")}` : ""}</p>
      <div class="live">${buses.map(({ bus, spot }) => `<button type="button" data-key="${h(bus.id)}" data-bus="${h(bus.id)}"><b>${tr("Next stop {s}", { s: h(nameOf(spot!.stops[spot!.next])) })}</b><span>${board(busType(bus))} ${[...extras(bus), this.seen(bus)].join(" · ")}</span></button>`).join("")}</div>`}
      ${part === "find" ? `<button type="button" class="play" data-bus="drive">${tr("Drive this bus")}</button>` : ""}
      ${part === "track" || part === "fare" ? "" : `<p class="kind">${tr("{n} stops, with the next bus by the timetable", { n: way.stops.length })}</p>
      <ol class="stops" style="--c:#ff8fc0">${way.stops.map((s, i) => `<li><span>${h(nameOf(s))}</span><b>${times[i] < Infinity ? this.on.clockAt(times[i]) : ""}</b></li>`).join("")}</ol>`}
      ${part === "find" || part === "fare" ? "" : this.note()}`;
  }

  /** The fare between two stops of the route. */
  private fareHtml(way: Way): string {
    const at = way.stops.map((s) => this.transit.stops.indexOf(s));
    const last = at.length - 1;
    const [a, b] = this.trip && this.trip[0] < this.trip[1] ? this.trip : [Math.min(this.trip?.[0] ?? 0, last - 1), last];
    let fare = null;
    for (const r of way.routes) {
      const [i, j] = [r.stops.indexOf(at[a]), r.stops.lastIndexOf(at[b])];
      if (r.stages && i >= 0 && j > i) fare ??= busFare(r.stages[i], r.stages[j]);
    }
    const options = (from: number, to: number, is: number) => way.stops.slice(from, to).map((s, i) => `<option value="${from + i}"${from + i === is ? " selected" : ""}>${h(nameOf(s))}</option>`).join("");
    return `<label>${tr("From")} <select id="fare-from">${options(0, last, a)}</select></label>
      <label>${tr("To")} <select id="fare-to">${options(a + 1, last + 1, b)}</select></label>
      ${fare ? `<dl class="fares" role="status"><div><dt>${board("ordinary")}</dt><dd>₹${fare.ordinary}</dd></div><div><dt>${board("deluxe")}</dt><dd>₹${fare.deluxe}</dd></div></dl>` : `<p class="kind" role="status">${tr("The fare stages of this route are not known.")}</p>`}
      <p class="note">${tr("One adult, from MTC's fare table. The number of stages is an estimate, so the conductor's fare may differ a little. Other kinds of bus cost more: see Bus types.")}</p>`;
  }

  private busHtml(b: LiveBus, spot: Spot | null): string {
    return `${this.heading(spot ? ` ${tr("to {s}", { s: h(nameOf(spot.stops[spot.stops.length - 1])) })}` : " ")}
      <p>${board(busType(b))} ${[...extras(b), h(b.plate)].filter(Boolean).join(" · ")}</p>
      <p class="kind" role="status">${this.seen(b)}${this.failed ? `. ${tr("Live buses could not load. Trying again.")}` : ""}</p>
      ${spot ? `<ol class="stops" style="--c:#ff8fc0">${spot.stops.slice(spot.next).map((s, i) => `<li class="${i ? "" : "soon"}"><span>${h(nameOf(s))}</span><b>${tr("about {t}", { t: mins(spot.eta[i]) })}</b></li>`).join("")}</ol>` : ""}
      ${this.note()}`;
  }

  /** MTC's five kinds of bus, to tell apart by their boards and in 3D, and where its buses are kept. */
  private kindsHtml(): string {
    const total = (i: 2 | 3) => count(DEPOTS.reduce((n, d) => n + d[i], 0));
    const { part } = this;
    if (part && part !== "types" && part !== "depots") return "";
    const open = part === "depots" || (!part && this.kind === "depots");
    return `${part === "types" && this.choices.length ? `<button type="button" class="play" data-bus="drive">${tr("Drive a bus")}</button>` : ""}${part === "depots" ? "" : `${part ? "" : `<h3 class="kinds">${tr("Kinds of MTC bus")}</h3>`}
      <div class="live">${BUS_TYPES.map((t) => `<button type="button" data-kind="${t.id}" aria-expanded="${t.id === this.kind}"><span>${board(t.id)} ${tr("₹{a} to ₹{b}", { a: t.fare[0], b: t.fare[1] })} · ${tr("{n} services", { n: count(t.services) })}</span>${t.id === this.kind ? `<span>${tr(t.about)}${t.free ? ` ${tr("Free for women and transgender passengers.")}` : ""}${t.unsure ? ` ${tr("The colour of the real bus may differ.")}` : ""}</span>` : ""}</button>`).join("")}
      <button type="button" data-kind="depots" aria-expanded="${open}"${part ? " hidden" : ""}><span><b>${tr("{n} depots", { n: DEPOTS.length })}</b> ${tr("{a} buses for {b} services a day", { a: total(2), b: total(3) })}</span></button></div>`}
      ${part === "depots" ? `<p><b>${tr("{n} depots", { n: DEPOTS.length })}</b> ${tr("{a} buses for {b} services a day", { a: total(2), b: total(3) })}</p>` : ""}
      ${open ? `<table class="depots"><thead><tr><th>${tr("Depot")}</th><th>${tr("Buses")}</th><th>${tr("Services")}</th></tr></thead><tbody>${DEPOTS.map(([name, ta, fleet, runs, ev]) => `<tr><td>${h(nameOf({ name, nameTa: ta }))}${ev ? ` <small>${tr("Electric")}</small>` : ""}</td><td>${fleet}</td><td>${runs}</td></tr>`).join("")}</tbody></table>` : ""}
      <p class="note">${tr("Planned services, not buses on the road now. {who}: depots on 12 October 2026, the rest read on 29 December 2026. MTC counts Gold apart from the total. The 3D buses are our own drawings.", { who: '<a href="https://mtcbus.tn.gov.in/Home/busservices" target="_blank" rel="noopener">MTC</a>' })}</p>`;
  }

  private note(): string {
    return `<p class="note">${tr("Live positions are real GPS from MTC buses, shared by {who}. They can be a few minutes old. Minutes to each stop are estimates from the timetable, without traffic.", { who: '<a href="https://maps.reclaim.city" target="_blank" rel="noopener">Reclaim Chennai</a>' })}</p>`;
  }
}
