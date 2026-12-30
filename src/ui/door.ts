import { hop as walkTo, search, type Hop, type Place } from "../sim/door.ts";
import { toXZ } from "../sim/geo.ts";
import type { Network } from "../sim/network.ts";
import { platformOf, terminus } from "../sim/platforms.ts";
import { BUS, METRO, RAIL, type Journey, type Kind, type Plan, type Stop, type Transit } from "../sim/plan.ts";
import type { LineTimetable } from "../sim/timetable.ts";
import { arrivals } from "./arrivals.ts";
import { nameOf, tr } from "./lang.ts";
import { colourOf, type PlanShow } from "./map.ts";
import { loadTransit, type Loaded } from "./transit.ts";

/** Stops of one name this near each other are one place to search for (m). */
const TWINS = 500;
/** Longer than this until it is time to leave means the day's service is over (s). */
const LONG_WAIT = 3600;
/** One way of travelling is worth saying it is slow when mixing them saves this much (s), and this share of the time. */
const SLOW = 600;
const SLOW_PART = 0.25;

const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const mins = (s: number) => tr("{n} min", { n: Math.max(1, Math.round(s / 60)) });
const far = (m: number) => (m < 950 ? tr("{n} m", { n: Math.max(1, Math.round(m / 50)) * 50 }) : tr("{n} km", { n: (m / 1000).toFixed(1) }));

export interface Doors {
  now(): number;
  /** Day of the week, 0 for Sunday. */
  day(): number;
  /** Show this on the map. */
  draw(show: PlanShow): void;
  clockAt(s: number): string;
  /** Open the station-to-station ticket. */
  ticket(from: string, to: string): void;
  live(): boolean;
  /** Track a bus: its number, and its id if it is live. */
  track(name: string, id: string | null): void;
  /** The last train for a trip, for someone this many seconds from the first platform. */
  last(from: string, to: string, reach: number): string;
  /** Farther than this from every station is not Chennai (km). */
  far: number;
  /** The station the person is at, if known. */
  here: string | null;
}

/** A bus stop on the map. */
export interface StopAt {
  name: string;
  x: number;
  z: number;
}
const stopPlace = ({ name, x, z }: StopAt): Place => ({ name, nameTa: null, near: "MTC bus stop", also: "", x, z, rank: 0 });

/** The parts a PlaceBox needs. */
export const field = (id: string, label: string, hint: string) => `<div class="place"><label for="${id}">${label}</label><input id="${id}" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" placeholder="${hint}" /><ul id="${id}-list" role="listbox" aria-label="${label}" hidden></ul></div>`;

/** A box to type a place in, with a list of matches. */
export class PlaceBox {
  place: Place | null = null;
  private found: Place[] = [];
  private at = -1;
  private readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private readonly places: Place[];

  constructor(root: HTMLElement, places: Place[], picked: () => void, find = search<Place>) {
    this.input = root.querySelector("input")!;
    this.list = root.querySelector("ul")!;
    this.places = places;
    this.input.oninput = () => {
      this.place = null;
      this.found = find(places, this.input.value, 6);
      this.at = this.found.length ? 0 : -1;
      this.draw();
    };
    this.input.onkeydown = (e) => {
      if (this.list.hidden) return;
      const n = this.found.length;
      if (e.key === "ArrowDown" && n) this.at = (this.at + 1) % n;
      else if (e.key === "ArrowUp" && n) this.at = (this.at + n - 1) % n;
      else if (e.key === "Enter" && this.found[this.at]) {
        this.set(this.found[this.at]);
        picked();
      } else if (e.key === "Escape") {
        this.shut();
        e.stopPropagation();
      } else return;
      e.preventDefault();
      if (!this.list.hidden) this.draw();
    };
    this.input.onblur = () => {
      // The best match is what most people mean when they move on without choosing.
      if (!this.place && this.found.length) this.set(this.found[0]);
      this.shut();
    };
    // Before the box loses focus, so the tap counts.
    this.list.onpointerdown = (e) => e.preventDefault();
    this.list.onclick = (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>("[data-n]");
      if (!li) return;
      this.set(this.found[Number(li.dataset.n)]);
      picked();
    };
  }

  set(p: Place | null): void {
    this.place = p;
    this.found = [];
    this.input.value = p ? nameOf(p) : "";
    this.shut();
  }

  focus(): void {
    this.input.focus();
  }

  private shut(): void {
    this.list.hidden = true;
    this.input.setAttribute("aria-expanded", "false");
    this.input.removeAttribute("aria-activedescendant");
  }

  private draw(): void {
    const near = (p: Place) => {
      const area = p.near && this.places.find((o) => o.name === p.near);
      return p.near === "Metro station" || p.near === "MTC bus stop" ? tr(p.near) : area ? nameOf(area) : p.near;
    };
    const empty = this.input.value.trim().length > 1 && !this.found.length;
    this.list.innerHTML = empty ? `<li class="none">${tr("No place found. Try another spelling or a place nearby.")}</li>` : this.found.map((p, i) => `<li role="option" id="${this.list.id}-${i}" data-n="${i}" aria-selected="${i === this.at}">${h(nameOf(p))}<small>${h(near(p))}</small></li>`).join("");
    this.list.hidden = !empty && !this.found.length;
    this.input.setAttribute("aria-expanded", String(!this.list.hidden));
    if (this.at >= 0) this.input.setAttribute("aria-activedescendant", `${this.list.id}-${this.at}`);
  }
}

/** Trips from any place to any other by metro, bus and suburban train, drawn on the flat map. */
export class Planner {
  private readonly box: HTMLElement;
  private readonly transit: Transit;
  private readonly on: Doors;
  private readonly places: Place[];
  private readonly stations = new Map<string, Place>();
  private readonly base: Loaded["base"];
  /** The starting place filled in for them, which a new station may replace. */
  private mine: Place | null = null;
  private from!: PlaceBox;
  private to!: PlaceBox;
  private answer: { from: Place; to: Place; time: number; found: Plan } | null = null;
  private easy = false;
  /** Stops keeping the list of buses up to date. */
  private quiet: (() => void) | null = null;
  /** Keep to one way of travelling, or null for all together. */
  private only: Kind | null = null;

  static async load(base: string, box: HTMLElement, net: Network, tables: LineTimetable[], on: Doors): Promise<Planner> {
    return new Planner(box, net, await loadTransit(base, net, tables), on);
  }

  private constructor(box: HTMLElement, net: Network, { transit, places, base }: Loaded, on: Doors) {
    [this.box, this.transit, this.on] = [box, transit, on];
    const stations = [...net.byId.values()].map((all) => all.find((s) => s.stop)).filter((s) => !!s);
    for (const s of stations) this.stations.set(s.id, { name: s.name, nameTa: s.nameTa, near: "Metro station", also: "", x: s.x, z: s.z, rank: -0.5 });
    // The two sides of a road, and the stops around a junction, are one place to someone who types its name.
    const seen = new Map<string, Place[]>();
    for (const s of transit.stops) {
      if (s.kind !== BUS) continue;
      const twins = seen.get(s.name) ?? [];
      if (twins.some((p) => Math.hypot(p.x - s.x, p.z - s.z) < TWINS)) continue;
      twins.push({ name: s.name, nameTa: null, near: "MTC bus stop", also: "", x: s.x, z: s.z, rank: 2.5 });
      seen.set(s.name, twins);
    }
    this.places = [...this.stations.values(), ...places, ...[...seen.values()].flat()];
    this.base = base;
    this.build();
    if (on.here) this.startAt(on.here);
  }

  /** Start from this station, unless they have chosen a place themselves. */
  startAt(id: string): void {
    if (this.from.place !== this.mine) return;
    this.mine = this.stations.get(id) ?? null;
    this.from.set(this.mine);
  }

  /** The one way of travelling it keeps to, or null for all. */
  get way(): Kind | null {
    return this.only;
  }

  /** What is in the two boxes. */
  get ends(): [Place | null, Place | null] {
    return [this.from.place, this.to.place];
  }

  /** The panel has just opened, for one way of travelling or all, at one of its boxes if asked. */
  open(only: Kind | null, box?: "from" | "to"): void {
    if (box || only !== this.only) this.answer = null;
    this.only = only;
    this.draw();
    if (box) this[box].focus();
    // Someone who let the page see where they are is spared the tap. Nobody is asked before they tap.
    if (only === BUS && !this.from.place) void navigator.permissions?.query({ name: "geolocation" }).then((p) => p.state === "granted" && !this.from.place && this.locate()).catch(() => {});
  }

  /** A station or bus stop tapped on the map fills the first empty box, or the one asked for. */
  pick(on: string | StopAt, end?: "from" | "to"): void {
    const place = typeof on === "string" ? this.stations.get(on) : stopPlace(on);
    if (!place || (this.answer && !end)) return;
    this[end ?? (this.from.place ? "to" : "from")].set(place);
    if (this.from.place && this.to.place) this.show();
    else if (end) {
      this.answer = null;
      this.draw();
      const start = end === "from";
      this.say(tr(start ? "Now type where to go, or tap a stop on the map." : "Now type where you start, or tap a stop on the map."));
    }
  }

  /** Write everything in the current language, keeping what was chosen. */
  build(): void {
    const was = [this.from?.place, this.to?.place];
    this.box.innerHTML = `<form>${field("door-from", tr("From where?"), tr("Such as Marina Beach or T. Nagar"))}<button type="button" id="door-me">${tr("Use my location")}</button>${field("door-to", tr("To where?"), tr("Such as Marina Beach or T. Nagar"))}<p id="door-say" role="alert"></p><button type="submit" class="primary">${tr("Show the way")}</button></form><div id="door-way" aria-live="polite"></div>`;
    const [a, b] = this.box.querySelectorAll<HTMLElement>(".place");
    this.from = new PlaceBox(a, this.places, () => this.to.place || this.to.focus());
    this.to = new PlaceBox(b, this.places, () => this.from.place && this.show());
    if (was[0]) this.from.set(was[0]);
    if (was[1]) this.to.set(was[1]);
    this.$("form").onsubmit = (e) => {
      e.preventDefault();
      this.show();
    };
    this.$("#door-me").onclick = () => this.locate();
    this.$("#door-way").onclick = (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>("[data-door]")?.dataset.door;
      const metro = this.metro();
      if (act === "ticket" && metro) this.on.ticket(metro.from, metro.to);
      if (act === "fastest" || act === "easiest") {
        this.easy = act === "easiest";
        this.draw();
        this.$(`[data-door="${act}"]`).focus();
      }
      if (act === "change") {
        this.answer = null;
        this.draw();
        this.to.focus();
      }
      if (act === "all") {
        this.only = null;
        this.show();
      }
      if (act === "back") {
        const [from, to] = [this.from.place, this.to.place];
        this.from.set(to);
        this.to.set(from);
        this.show();
      }
    };
    this.draw();
  }

  private $<T extends HTMLElement>(sel: string): T {
    return this.box.querySelector<T>(sel)!;
  }

  private say(s: string): void {
    this.$("#door-say").textContent = s;
  }

  private locate(): void {
    const button = this.$<HTMLButtonElement>("#door-me");
    const failed = (s: string) => {
      button.disabled = false;
      this.say(s);
    };
    // Browsers only tell pages that came over a secure link.
    if (!isSecureContext) return failed(tr("Your browser shares your location only with secure (https) pages. Type a place instead, or tap a stop on the map."));
    if (!navigator.geolocation) return failed(tr("This browser can't share your location. Type a place instead."));
    button.disabled = true;
    this.say(tr("Finding you…"));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const [x, z] = toXZ(coords.longitude, coords.latitude);
        if (!this.places.some((p) => p.near === "Metro station" && Math.hypot(p.x - x, p.z - z) < this.on.far * 1000)) return failed(tr("You are far from Chennai Metro. Type a place to start from."));
        failed("");
        const here = { name: "My location", nameTa: "என் இருப்பிடம்", near: "", also: "", x, z, rank: 0 };
        this.from.set(here);
        const halts = this.transit.stops.filter((s) => s.kind === BUS);
        if (this.only === BUS && halts.length) {
          const s = halts.reduce((a, b) => (Math.hypot(b.x - x, b.z - z) < Math.hypot(a.x - x, a.z - z) ? b : a));
          this.from.set(stopPlace(s));
          this.say(tr("Nearest bus stop: {s}, {d} away.", { s: s.name, d: far(walkTo(here, s).metres) }));
        }
        if (this.to.place) this.show();
        else this.to.focus();
      },
      () => failed(tr("Your location could not be found. Type a place instead.")),
      { timeout: 10_000, maximumAge: 60_000 },
    );
  }

  private show(): void {
    // Choosing with the keyboard's Go button counts as leaving the box.
    (document.activeElement as HTMLElement | null)?.blur();
    const [from, to] = [this.from.place, this.to.place];
    this.answer = null;
    this.say(!from || !to ? tr("Choose a place from the list for both.") : from === to ? tr("Choose two different places.") : "");
    if (from && to && from !== to) {
      const time = this.on.now();
      this.answer = { from, to, time, found: this.transit.plan(from, to, time, this.on.day(), this.only) };
      this.easy = false;
    }
    this.draw();
  }

  private get journey(): Journey | null {
    return (this.easy ? this.answer?.found.easiest : this.answer?.found.fastest) ?? null;
  }

  /** The first and last metro stations, when the metro parts need only one ticket. */
  private metro(): { from: string; to: string; reach: number } | null {
    const legs = this.journey?.legs ?? [];
    const on = legs.filter((l) => l.kind === METRO);
    if (!on.length || legs.lastIndexOf(on[on.length - 1]) - legs.indexOf(on[0]) !== on.length - 1) return null;
    return { from: on[0].from.station!.id, to: on[on.length - 1].to.station!.id, reach: on[0].leave - this.journey!.leave };
  }

  /** Show the answer in the panel and on the map. */
  draw(): void {
    const way = this.$("#door-way");
    const { journey } = this;
    this.box.classList.toggle("found", !!this.answer);
    document.querySelector("#plan-h")!.textContent = this.only === METRO ? tr("Trip by metro") : this.only === BUS ? tr("Trip by MTC bus") : this.only === RAIL ? tr("Trip by local train") : tr("Plan a trip");
    way.innerHTML = this.answer ? this.html(this.answer, journey) : "";
    this.quiet?.();
    this.quiet = null;
    const i = journey?.legs.findIndex((l) => l.kind === BUS) ?? -1;
    if (journey && i >= 0) {
      const leg = journey.legs[i];
      const there = i ? journey.legs[i - 1].arrive + leg.walk.seconds - this.on.now() : leg.walk.seconds;
      const at = (s: Stop) => this.transit.stops.indexOf(s);
      this.quiet = arrivals(this.$("#door-buses"), this.transit, {
        stop: at(leg.from), to: { stop: at(leg.to), name: nameOf(leg.to) }, walk: Math.max(0, there), title: tr("Buses you can take from {s}", { s: h(nameOf(leg.from)) }),
        now: this.on.now, day: this.on.day, live: this.on.live, track: this.on.track,
      });
    }
    document.querySelector("#plan")!.scrollTop = 0;
    this.on.draw({ ...this.base, from: this.answer?.from ?? null, to: this.answer?.to ?? null, journey });
  }

  /** Where one way of travelling does not suit the trip, say why. */
  private doubt({ from, to, time }: NonNullable<typeof this.answer>, j: Journey | null): string {
    if (this.only === null) return "";
    const best = this.transit.plan(from, to, time, this.on.day()).fastest;
    const far = j && [j.legs[0].walk, j.end].some((x) => !x.walk);
    const slow = j && best && j.arrive - best.arrive > Math.max(SLOW, (j.arrive - time) * SLOW_PART);
    const why = [far ? tr("The nearest stop is too far to walk to, so this needs an auto.") : "", slow ? tr("Mixing metro, bus and train is faster: {t}.", { t: mins(best.arrive - time) }) : ""].filter(Boolean).join(" ");
    return why && `<p class="near">${why}</p>`;
  }

  private html({ from, to, time, found: { direct, fastest, easiest } }: NonNullable<typeof this.answer>, journey: Journey | null): string {
    const at = (s: number) => `<b>${this.on.clockAt(s)}</b>`;
    const hop = (x: Hop, place: string) => `<li style="--c:#a9b4c0"><b class="do">${tr(x.walk ? "Walk to {s}" : "Take an auto to {s}", { s: place })}</b><span>${tr("About {t}, {d}", { t: mins(x.seconds), d: far(x.metres) })}</span></li>`;
    const heading = `<div class="ends"><h3>${tr("{a} to {b}", { a: h(nameOf(from)), b: h(nameOf(to)) })}</h3><button type="button" data-door="change">${tr("Change")}</button></div>`;
    const back = `<button type="button" data-door="back">${tr("Return trip")}</button>${this.only === null ? "" : `<button type="button" class="primary" data-door="all">${tr("Compare all modes")}</button>`}`;
    if (!journey) return `${heading}<p>${tr(direct.walk ? "Walking is the quickest way." : this.only === null ? "No bus or train was found for this trip." : this.only === BUS && !this.transit.stops.some((s) => s.kind === BUS) ? "The bus timetable is not part of this copy of the site, so routes, stops, times and live buses are not shown." : "This way of travelling does not make this trip.")}</p><ol class="steps">${hop(direct, h(nameOf(to)))}</ol><div class="acts">${back}</div>`;
    const closed = journey.leave - time > LONG_WAIT;
    const card = (j: Journey, act: "fastest" | "easiest", title: string) => {
      const n = j.legs.length - 1;
      return `<button type="button" data-door="${act}" aria-pressed="${j === journey}"><span>${title}</span><b>${mins(j.arrive - (closed ? j.leave : time))}</b>
        <span class="rides">${j.legs.map((l) => `<i style="--c:${colourOf(l)}">${l.kind === BUS ? h(l.name) : tr(l.kind === METRO ? l.name : "Train")}</i>`).join("")}</span>
        <small>${tr("Arrive")} ${this.on.clockAt(j.arrive)}</small><small>${n ? tr(n > 1 ? "{n} changes" : "1 change", { n }) : tr("No changes")}, ${tr("walk {d}", { d: far(j.walk) })}</small></button>`;
    };
    const same = JSON.stringify(brief(fastest!)) === JSON.stringify(brief(easiest!));
    const metro = this.metro();
    const steps = journey.legs.map((l, i) => {
      const last = journey.legs[i - 1];
      const s = l.from.station;
      const no = s && platformOf(s, l.dir);
      const end = h(nameOf(s ? terminus(s, l.dir) : l.end));
      const title = l.kind === METRO ? tr("{line} to {end}", { line: tr(l.name), end }) : tr(l.kind === BUS ? "Bus {n} to {end}" : "Suburban train to {end}", { n: h(l.name), end });
      const stops = l.stops.length - 1;
      // Changing at the same stop needs no walk worth a step of its own.
      return `${last && l.walk.metres < 60 ? "" : hop(l.walk, h(nameOf(l.from)))}<li style="--c:${colourOf(l)}"><b class="do">${title}</b>${tr(no ? "Leaves {s} at {t}, Platform {n}." : "Leaves {s} at {t}.", { s: h(nameOf(l.from)), t: at(l.leave), n: no ?? "" })} ${tr("Get off at {s} at {t}.", { s: h(nameOf(l.to)), t: at(l.arrive) })}<span>${tr(stops > 1 ? "{n} stops" : "1 stop", { n: stops })}</span></li>`;
    });
    const fares = [
      ...(journey.metroFare ? [[tr("Metro fare"), `₹${journey.metroFare}`]] : []),
      ...(journey.busFare ? [[tr("Bus fare, ordinary"), tr("about ₹{n}", { n: journey.busFare.ordinary })], [tr("Bus fare, deluxe"), tr("about ₹{n}", { n: journey.busFare.deluxe })]] : journey.legs.some((l) => l.kind === BUS) ? [[tr("Bus fare"), tr("Not known")]] : []),
      ...(this.only === RAIL ? [[tr("Local train fare"), tr("Not known")]] : []),
    ];
    const first = journey.legs[0];
    const soon = this.only === null || first.kind === BUS ? [] : this.transit.departures(first, first.leave, this.on.day());
    return `${heading}
      ${this.doubt(this.answer!, journey)}
      ${closed ? `<p class="near">${tr("Nothing useful runs now. This is the next trip.")}</p>` : ""}
      <div class="ways" role="group" aria-label="${tr("Ways to go")}">${same ? card(journey, "fastest", tr("Fastest and easiest")) : card(fastest!, "fastest", tr("Fastest")) + card(easiest!, "easiest", tr("Easiest"))}</div>
      <p>${tr("Leave at {t}.", { t: at(journey.leave) })}</p>
      <ol class="steps">${steps.join("")}${hop(journey.end, h(nameOf(to)))}</ol>
      ${soon.length ? `<p class="kind">${tr("Next from {s}", { s: h(nameOf(first.from)) })}</p><p class="soon-list">${soon.map((d) => `<span>${this.on.clockAt(d.leave)}</span>`).join("")}</p>` : ""}
      ${journey.legs.some((l) => l.kind === BUS) ? '<div id="door-buses" class="coming"></div>' : ""}
      ${fares.length ? `<dl class="fares">${fares.map(([what, price]) => `<div><dt>${what}</dt><dd>${price}</dd></div>`).join("")}</dl>` : ""}
      ${metro && !closed && journey.legs.every((l) => l.kind === METRO) ? this.on.last(metro.from, metro.to, metro.reach) : ""}
      <div class="acts">${metro ? `<button type="button" data-door="ticket">${tr("Ticket and platforms")}</button>` : ""}${back}</div>
      <p class="note">${tr("Bus and suburban train times come from timetables collected by volunteers in 2025 and 2026. They are not live, so allow extra time. Walking times are estimates. Bus fares follow MTC's fare table; the number of stages is an estimate, and AC buses cost more. Suburban train fares are not included.")}</p>`;
  }
}

/** What makes two ways the same to a passenger. */
const brief = (j: Journey) => j.legs.map((l) => [l.name, l.from.name, l.to.name, l.leave]);
