import { doorToDoor, search, type Answer, type Hop, type Place, type PlaceRow } from "../sim/door.ts";
import { toXZ } from "../sim/geo.ts";
import type { Network } from "../sim/network.ts";
import { platformOf, terminus } from "../sim/platforms.ts";
import type { LineTimetable } from "../sim/timetable.ts";
import { nameOf, tr } from "./lang.ts";

/** Longer than this until the first train means the metro is closed now (s). */
const LONG_WAIT = 3600;

const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const mins = (s: number) => tr("{n} min", { n: Math.max(1, Math.round(s / 60)) });
const far = (m: number) => (m < 950 ? tr("{n} m", { n: Math.max(1, Math.round(m / 50)) * 50 }) : tr("{n} km", { n: (m / 1000).toFixed(1) }));

export interface Doors {
  now(): number;
  clockAt(s: number): string;
  /** Open the station-to-station ticket. */
  ticket(from: string, to: string): void;
  /** The last train for a trip, for someone this many seconds from the first platform. */
  last(from: string, to: string, reach: number): string;
  /** Farther than this from every station is not Chennai (km). */
  far: number;
  /** The station the person is at, if known. */
  here: string | null;
}

/** A box to type a place in, with a list of matches. */
class PlaceBox {
  place: Place | null = null;
  private found: Place[] = [];
  private at = -1;
  private readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private readonly places: Place[];

  constructor(root: HTMLElement, places: Place[], picked: () => void) {
    this.input = root.querySelector("input")!;
    this.list = root.querySelector("ul")!;
    this.places = places;
    this.input.oninput = () => {
      this.place = null;
      this.found = search(places, this.input.value, 6);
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
      return p.near === "Metro station" ? tr("Metro station") : area ? nameOf(area) : p.near;
    };
    const empty = this.input.value.trim().length > 1 && !this.found.length;
    this.list.innerHTML = empty ? `<li class="none">${tr("No place found. Try another spelling or a place nearby.")}</li>` : this.found.map((p, i) => `<li role="option" id="${this.list.id}-${i}" data-n="${i}" aria-selected="${i === this.at}">${h(nameOf(p))}<small>${h(near(p))}</small></li>`).join("");
    this.list.hidden = !empty && !this.found.length;
    this.input.setAttribute("aria-expanded", String(!this.list.hidden));
    if (this.at >= 0) this.input.setAttribute("aria-activedescendant", `${this.list.id}-${this.at}`);
  }
}

/** Trips from any place to any other: the walk or ride to a station, the trains, and the last stretch. */
export class DoorToDoor {
  private readonly box: HTMLElement;
  private readonly net: Network;
  private readonly tables: LineTimetable[];
  private readonly on: Doors;
  private readonly places: Place[];
  private readonly stations = new Map<string, Place>();
  /** The starting place filled in for them, which a new station may replace. */
  private mine: Place | null = null;
  private from!: PlaceBox;
  private to!: PlaceBox;
  private answer: { from: Place; to: Place; time: number; found: Answer } | null = null;

  static async load(base: string, box: HTMLElement, net: Network, tables: LineTimetable[], on: Doors): Promise<DoorToDoor> {
    const res = await fetch(`${base}places.json`);
    if (!res.ok) throw new Error(`places.json: HTTP ${res.status}`);
    const rows = (await res.json()) as PlaceRow[];
    return new DoorToDoor(box, net, tables, on, rows.map(([name, ta, near, x, z, rank, also]) => ({ name, nameTa: ta || null, near, x, z, rank, also })));
  }

  private constructor(box: HTMLElement, net: Network, tables: LineTimetable[], on: Doors, places: Place[]) {
    [this.box, this.net, this.tables, this.on] = [box, net, tables, on];
    const stations = [...net.byId.values()].map((all) => all.find((s) => s.stop)).filter((s) => !!s);
    for (const s of stations) this.stations.set(s.id, { name: s.name, nameTa: s.nameTa, near: "Metro station", also: "", x: s.x, z: s.z, rank: -0.5 });
    this.places = [...this.stations.values(), ...places];
    this.build();
    if (on.here) this.startAt(on.here);
  }

  /** Start from this station, unless they have chosen a place themselves. */
  startAt(id: string): void {
    if (this.from.place !== this.mine) return;
    this.mine = this.stations.get(id) ?? null;
    this.from.set(this.mine);
  }

  /** Draw everything in the current language, keeping what was chosen. */
  build(): void {
    const was = [this.from?.place, this.to?.place];
    const field = (id: string, label: string) => `<div class="place"><label for="${id}">${label}</label><input id="${id}" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" placeholder="${tr("Such as Marina Beach or T. Nagar")}" /><ul id="${id}-list" role="listbox" aria-label="${label}" hidden></ul></div>`;
    this.box.innerHTML = `<form>${field("door-from", tr("From where?"))}<button type="button" id="door-me">${tr("Use my location")}</button>${field("door-to", tr("To where?"))}<p id="door-say" role="alert"></p><button type="submit" class="primary">${tr("Show the way")}</button></form><div id="door-way" aria-live="polite"></div>`;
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
      const trip = this.answer?.found.trip;
      if (act === "ticket" && trip) this.on.ticket(trip.from.id, trip.to.id);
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
    if (!navigator.geolocation) return failed(tr("This browser can't share your location. Type a place instead."));
    button.disabled = true;
    this.say(tr("Finding you…"));
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const [x, z] = toXZ(coords.longitude, coords.latitude);
        if (!this.places.some((p) => p.near === "Metro station" && Math.hypot(p.x - x, p.z - z) < this.on.far * 1000)) return failed(tr("You are far from Chennai Metro. Type a place to start from."));
        failed("");
        this.from.set({ name: "My location", nameTa: "என் இருப்பிடம்", near: "", also: "", x, z, rank: 0 });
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
      this.answer = { from, to, time, found: doorToDoor(this.net, this.tables, from, to, time) };
    }
    this.draw();
    if (this.answer) this.$("#door-way").scrollIntoView({ block: "nearest" });
  }

  private draw(): void {
    const way = this.$("#door-way");
    if (!this.answer) return void (way.innerHTML = "");
    const { from, to, time, found: { trip, direct } } = this.answer;
    const at = (s: number) => `<b>${this.on.clockAt(s)}</b>`;
    const hop = (x: Hop, place: string) => `<li style="--c:#a9b4c0"><b class="do">${tr(x.walk ? "Walk to {s}" : "Take an auto or bus to {s}", { s: place })}</b><span>${tr("About {t}, {d}", { t: mins(x.seconds), d: far(x.metres) })}</span></li>`;
    const heading = `<h3>${tr("{a} to {b}", { a: h(nameOf(from)), b: h(nameOf(to)) })}</h3>`;
    const acts = (ticket: boolean) => `<div class="acts">${ticket ? `<button type="button" class="primary" data-door="ticket">${tr("Ticket and platforms")}</button>` : ""}<button type="button" data-door="back">${tr("Return trip")}</button></div>`;
    const note = `<p class="note">${tr("Walking and road times are estimates from the straight distance, not checked street by street. Trains follow the timetable estimate. Fares do not include autos or buses.")}</p>`;
    if (!trip) {
      way.innerHTML = `${heading}<p>${tr("The metro does not help for this trip.")}</p><ol class="steps">${hop(direct, h(nameOf(to)))}</ol>${acts(false)}${note}`;
      return;
    }
    const closed = trip.leave - time > LONG_WAIT;
    way.innerHTML = `${heading}
      ${closed ? `<p class="near">${tr("No trains now. This is the first trip of the morning.")}</p>` : ""}
      <dl class="sum"><div><dt>${tr("Total time")}</dt><dd>${mins(trip.arrive - (closed ? trip.leave : time))}</dd></div><div><dt>${tr("Arrive")}</dt><dd>${this.on.clockAt(trip.arrive)}</dd></div><div><dt>${tr("Metro fare")}</dt><dd>₹${trip.fare}</dd></div></dl>
      <ol class="steps">${hop(trip.start, h(nameOf(trip.from)))}${trip.rides.map((r) => {
        const no = platformOf(r.from, r.dir);
        return `<li style="--c:${r.from.line.colour}"><b class="do">${tr("{line} to {end}", { line: tr(r.from.line.name), end: h(nameOf(terminus(r.from, r.dir))) })}</b>${tr(no ? "Leaves {s} at {t}, Platform {n}." : "Leaves {s} at {t}.", { s: h(nameOf(r.from)), t: at(r.leave), n: no ?? "" })} ${tr("Get off at {s} at {t}.", { s: h(nameOf(r.to)), t: at(r.arrive) })}</li>`;
      }).join("")}${hop(trip.end, h(nameOf(to)))}</ol><p class="note">${tr(direct.walk ? "Walking the whole way: about {t}." : "Straight there by auto or bus: about {t}.", { t: mins(direct.seconds) })}</p>${this.on.last(trip.from.id, trip.to.id, trip.start.seconds)}${acts(true)}${note}`;
  }
}
