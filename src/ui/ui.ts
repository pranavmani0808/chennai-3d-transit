import { isFuture, loadFuture, stationsOf, type FutureShow } from "../sim/future.ts";
import type { Network, Station } from "../sim/network.ts";
import { chennaiDay, type SimClock } from "../sim/clock.ts";
import { toXZ } from "../sim/geo.ts";
import { platformOf, terminus } from "../sim/platforms.ts";
import { planTrip, type Trip } from "../sim/fares.ts";
import { SERVICE_END, SERVICE_START, type LineTimetable, type TrainState } from "../sim/timetable.ts";
import { tripsBetween, type Ride } from "../sim/trips.ts";
import { Inside, type Room } from "./inside.ts";
import type { Buses } from "./bus.ts";
import type { ControlRoom } from "./control.ts";
import type { Planner, StopAt } from "./door.ts";
import type { Quality } from "../render/env.ts";
import { current, nameIn, nameOf, onLang, say, setLang, tr, type Lang } from "./lang.ts";
import type { LinesOn } from "./lines.ts";
import { drawNetwork, type BusShow, type Hit, type LocalPaths, type PlanShow } from "./map.ts";
import type { BusType } from "../sim/bustype.ts";
import { boxOf, height, spot, width } from "./page.ts";
import { keep } from "./keep.ts";
import { LastTrain } from "./last.ts";
import type { Lifts } from "./lifts.ts";
import { voice } from "./voice.ts";

export type MapKind = "3d" | "street" | "simple";
/** Panels that use the flat map in place of the city. */
const FLAT = ["plan", "bus"];
/** Farther than this from every station (km), someone is not in Chennai. */
const FAR = 30;

export type Light = "clock" | number;
export type Picked = { train: TrainState } | { station: string } | null;

export interface Actions {
  select(p: Picked): void;
  follow(t: TrainState): void;
  cab(t: TrainState): void;
  release(): void;
  flyTo(x: number, z: number): void;
  flyToStation(id: string): void;
  wholeCity(): void;
  light(l: Light): void;
  rain(on: boolean): void;
  traffic(on: boolean): void;
  labels(on: boolean): void;
  /** Show the bus roads and local train tracks. */
  lines(on: LinesOn): void;
  quality(q: Quality): void;
  /** Camera position and focus, for the map. */
  eye(): { x: number; z: number; fx: number; fz: number };
  watching(): TrainState | null;
  /** Stand in the 3D hall of an underground station, on the platform for trains in this direction. */
  hall(s: Station, dir: 1 | -1): void;
  /** The part of the screen the panels leave free, for the hall. */
  room(r: Room): void;
  /** What the boards over the two platforms say. */
  boards(lines: { to: string; platform: number | null; times: string }[]): void;
  /** Move the picture up by this many pixels. */
  lift(px: number): void;
  /** Show the Phase 2 lines as they would be on a date, or hide them. */
  future(show: FutureShow | null): void;
  /** Show the trip planner's map in the part of the screen its panel leaves free, or put the usual map back. */
  plan(show: PlanShow | null, free?: Room): void;
  /** Drive a bus of this kind along its route, on the street map. `done` is called at the end of it. */
  play?(route: Pick<BusShow, "name" | "work" | "stops">, look: BusType, done: () => void): Promise<void>;
  /** Remember the language chosen. */
  lang(l: Lang): void;
  /** Change between the 3D city, the street map and the simple map. */
  view(kind: MapKind): void;
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
export const minutes = (s: number) => (s < 45 ? h(tr("less than 1 min")) : tr("{n} min", { n: Math.round(s / 60) }));
/** Trains this many seconds apart belong to different days. */
const OVERNIGHT = 7200;
/** Within this distance someone is at the station, not just near it (km). */
const AT = 0.3;
export const clockAt = (s: number) => {
  const m = Math.floor(s / 60) % 1440;
  return `${Math.floor(m / 60) % 12 || 12}:${String(m % 60).padStart(2, "0")} ${m < 720 ? "AM" : "PM"}`;
};
/** Change a box to new HTML in place, so scrolling, focus, open lists and a tap in progress all survive. */
export const morph = (box: Element, html: string) => {
  if ((box as HTMLElement).dataset.html === html) return;
  (box as HTMLElement).dataset.html = html;
  const next = document.createElement("div");
  next.innerHTML = html;
  sync(box, next);
};
const keyOf = (n: Node) => (n instanceof HTMLElement ? n.dataset.key : undefined);
const sync = (was: Element, now: Element) => {
  const keys = new Set([...now.childNodes].map(keyOf));
  for (const o of [...was.childNodes]) if (keyOf(o) && !keys.has(keyOf(o))) o.remove();
  const old = [...was.childNodes];
  const count = now.childNodes.length;
  [...now.childNodes].forEach((n, i) => {
    const o = old[i];
    if (!o) was.append(n);
    else if (o.nodeName !== n.nodeName || keyOf(o) !== keyOf(n)) o.replaceWith(n);
    else if (n instanceof Element && o instanceof Element) {
      // Whether a list is open belongs to the person.
      for (const a of [...o.attributes]) if (a.name !== "open" && !n.hasAttribute(a.name)) o.removeAttribute(a.name);
      for (const a of n.attributes) if (a.name !== "open" && o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
      sync(o, n);
    } else if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue;
  });
  old.slice(count).forEach((o) => o.remove());
};
/** Station and line names in the current language, ready for HTML. */
const nm = (s: Station) => h(nameOf(s));
const brief = (s: Station) => h(short(nameOf(s)));
const ln = (l: { name: string }) => tr(l.name);
export const short = (name: string) => name.replace(/^Chennai International /, "").replace(/ Metro$/, "").replace(/^சென்னை (?=விமான)/, "");

const press = (sel: string, on: (b: HTMLElement) => boolean) => document.querySelectorAll<HTMLElement>(sel).forEach((b) => b.setAttribute("aria-pressed", String(on(b))));

export class Ui {
  private readonly net: Network;
  private readonly tables: LineTimetable[];
  private readonly clock: SimClock;
  private readonly act: Actions;
  private readonly card = $("#card");
  private readonly mini = $<HTMLCanvasElement>("#mini");
  private readonly bounds = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  private picked: Picked = null;
  private sinceText = 1;
  /** The underground station shown cut open in place of the city. */
  private below: Station[] | null = null;
  private readonly cut = new Inside(document.querySelector<SVGSVGElement>("#inside svg")!);
  private drawn = "";
  /** Stations open in 3D unless the person asked for the flat drawing. */
  private flat = false;
  /** The platform being looked at. */
  private spot: { s: Station; dir: 1 | -1 } | null = null;
  /** Where the person said they are. */
  private start: string | null = null;
  /** The station nearest the person, if they shared where they are. */
  private nearest: { id: string; km: number } | null = null;

  constructor(net: Network, tables: LineTimetable[], clock: SimClock, act: Actions, quality: Quality) {
    this.net = net;
    this.tables = tables;
    this.clock = clock;
    this.act = act;
    for (const l of net.lines)
      for (const s of l.stations) {
        this.bounds.x0 = Math.min(this.bounds.x0, s.x);
        this.bounds.x1 = Math.max(this.bounds.x1, s.x);
        this.bounds.z0 = Math.min(this.bounds.z0, s.z);
        this.bounds.z1 = Math.max(this.bounds.z1, s.z);
      }
    // The credits wrap on narrow screens, so the tabs sit on their real height.
    const foot = $("#credits");
    const about = $<HTMLDialogElement>("#about-us");
    $("#about-us-open").onclick = () => about.showModal();
    $("#about-us-close").onclick = () => about.close();
    // A tap beside it closes it too.
    about.onclick = (e) => e.target === about && about.close();
    this.wirePull();
    new ResizeObserver(() => document.documentElement.style.setProperty("--foot", `${foot.offsetHeight}px`)).observe(foot);
    this.last = new LastTrain(net, tables, clockAt, (from, to) => {
      $<HTMLSelectElement>("#to").value = to;
      this.openTicket({ from, to });
    });
    this.wireTicket();
    $("#go-from").onclick = () => void this.openPlan("from");
    $("#go-to").onclick = () => void this.openPlan("to");
    $("#plan-close").onclick = $("#bus-close").onclick = () => this.openTab("none");
    $("#bus-back").onclick = () => void this.openPlan(undefined, undefined, this.tripBack?.only);
    this.wireNext();
    this.wireControls(quality);
    this.wireMap();
    $("#lang").onclick = () => {
      voice.stop();
      setLang(current() === "ta" ? "en" : "ta");
      this.act.lang(current());
    };
    document.querySelectorAll<HTMLElement>("[data-control]").forEach((b) => (b.onclick = async () => {
      if (!this.control) {
        const { ControlRoom } = await import("./control.ts");
        this.control ??= new ControlRoom(this.net, this.tables, clockAt);
      }
      if (!this.control.open) this.control.show(this.clock.time);
    }));
    voice.onChange(() => this.voiceNote());
    onLang(() => this.relang());
    this.card.addEventListener("click", (e) => this.onCard(e));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.act.select(null);
    });
  }

  private wireTicket() {
    const [from, to] = [$<HTMLSelectElement>("#from"), $<HTMLSelectElement>("#to")];
    $("#ticket-close").onclick = () => this.openTab("none");
    $("#change-from").onclick = () => {
      this.start = null;
      this.askTrip();
      from.focus();
    };
    $("#trip").onsubmit = (e) => {
      e.preventDefault();
      const missing = !from.value ? from : !to.value ? to : null;
      $("#trip-say").textContent = missing ? tr("Choose a station.") : from.value === to.value ? tr("Choose two different stations.") : "";
      if (missing) return missing.focus();
      if (from.value !== to.value) this.showFare(from.value, to.value);
    };
    $("#fare").addEventListener("click", (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>("[data-trip]")?.dataset.trip;
      if (act === "back") {
        [from.value, to.value] = [to.value, from.value];
        this.showFare(from.value, to.value);
      } else if (act === "lifts") {
        this.stepFree = !this.stepFree;
        keep.set("lifts", this.stepFree ? "on" : "off");
        $("#lifts-on").setAttribute("aria-pressed", String(this.stepFree));
        void this.showLifts();
      } else if (act === "listen") voice.speak(this.spoken());
      else if (act === "new") {
        to.value = "";
        this.start = this.here ?? this.start;
        this.askTrip();
        to.focus();
      }
    });
  }

  /** Fill every list of choices in the current language, keeping what was chosen. */
  private fillOptions() {
    const put = (id: string, html: string) => {
      const box = $<HTMLSelectElement>(id);
      const was = box.value;
      box.innerHTML = html;
      box.value = was;
    };
    const none = `<option value="">${tr("Choose a station")}</option>`;
    const closed = (s: Station) => (s.stop ? "" : ` ${tr("(not open yet)")}`);
    const all = this.net.lines.map((l) => `<optgroup label="${ln(l)}">${l.stations.map((s) => `<option value="${s.id}"${s.stop ? "" : " disabled"}>${nm(s)}${closed(s)}</option>`).join("")}</optgroup>`).join("");
    put("#from", none + all);
    put("#to", none + all);
    const once = this.stationOptions(true);
    put("#next-at", none + once);
    put("#next-to", `<option value="">${tr("Any station")}</option>${once}`);
    const hour = (n: number) => clockAt(n * 3600).replace(":00", "");
    put("#next-when", `<option value="">${tr("In the next hour")}</option>${Array.from({ length: 19 }, (_, i) => `<option value="${i + 5}">${tr("{a} to {b}", { a: hour(i + 5), b: hour(i + 6) })}</option>`).join("")}`);
    const ways = this.tables.flatMap((t) => ([1, -1] as const).map((dir) => `<option value="${t.line.id}${dir}">${tr("{line} to {end}", { line: ln(t.line), end: brief(terminus(t.line.stations[0], dir)) })}</option>`));
    put("#track-way", `<option value="">${tr("All trains")}</option>${ways.join("")}`);
    if ($("#here").children.length) put("#here", this.stationOptions(false));
  }

  /** Say everything again in the language just chosen. */
  private relang() {
    this.showHere();
    this.fillOptions();
    const b = $("#lang");
    b.textContent = current() === "ta" ? "EN" : "தமிழ்";
    b.lang = current() === "ta" ? "en" : "ta";
    b.setAttribute("aria-label", current() === "ta" ? "English" : "தமிழில் காட்டு");
    $("#inside").style.setProperty("--sample", `"${tr("Sample station, not the exact layout")}"`);
    $("#flat").textContent = tr(this.flat ? "3D view" : "2D view");
    if (this.trip && !$("#fare").hidden) this.showFare(this.trip.from, this.trip.to);
    if (this.start) $("#known b").textContent = nameOf(this.net.byId.get(this.start)![0]);
    void this.door?.then((d) => d.build());
    void this.buses?.then((b) => b.build());
    if (this.future) this.fillFuture();
    $("#future-at").hidden = true;
    $("#trip-say").textContent = $("#where-say").textContent = "";
    $("#chip-say").textContent = tr(this.notice);
    this.voiceNote();
    this.drawn = "";
    this.sinceText = 1;
  }

  private control: ControlRoom | null = null;
  private trip: { from: string; to: string } | null = null;
  /** The notice on show, in English. */
  private notice = "";
  /** What was last said aloud, so it is said once. */
  private told = "";

  private voiceNote() {
    $("#voice-say").textContent = voice.problem || (voice.on ? tr("Follow a train to hear each next station.") : "");
  }

  /** While a train is followed with the voice on, say where it goes next and what to change to there. */
  private announce() {
    const t = voice.on ? this.act.watching() : null;
    if (!t?.running || t.phase === "turning" || t.next === t.last) {
      if (!t) this.told = "";
      return;
    }
    const key = `${t.id} ${t.next.id} ${voice.lang}`;
    if (key === this.told) return;
    this.told = key;
    const others = this.net.byId.get(t.next.id)!.filter((o) => o.line !== t.line && o.stop);
    voice.speak([
      voice.words("Next station {s}.", { s: nameIn(voice.lang, t.next) }),
      ...others.map((o) => voice.words("Change here for the {line}.", { line: voice.words(o.line.name) })),
      ...(t.next === t.to ? [voice.words("The train ends there.")] : []),
    ].join(" "));
  }

  private wireNext() {
    const [at, to, when] = ["#next-at", "#next-to", "#next-when"].map((s) => $<HTMLSelectElement>(s));
    at.onchange = to.onchange = when.onchange = () => (this.sinceText = 1);
    $("#track-way").onchange = () => (this.sinceText = 1);
    $("#next-close").onclick = $("#track-close").onclick = $("#future-close").onclick = () => this.openTab("none");
    for (const id of ["#next", "#track"])
      $(id).addEventListener("click", (e) => {
        const name = (e.target as HTMLElement).closest<HTMLElement>("[data-train]")?.dataset.train;
        const train = this.tables.flatMap((t) => t.trains).find((t) => t.id === name);
        if (!train?.running) return;
        this.act.select({ train });
        this.act.follow(train);
        this.fillCard();
      });
  }

  /** The trains from one station to another in the chosen hour. */
  private journeys(from: string, to: string): string {
    if (from === to) return `<p>${tr("Choose two different stations.")}</p>`;
    const when = $<HTMLSelectElement>("#next-when").value;
    const now = this.clock.time;
    const start = when ? Number(when) * 3600 : now;
    const trips = tripsBetween(this.net, this.tables, from, to, start, 3600);
    if (!trips.length) return `<p>${tr("No trains go there.")}</p>`;
    const later = trips[0][0].leave >= start + 3600;
    const rows = trips.map((rides) => {
      const [first, last] = [rides[0], rides[rides.length - 1]];
      return `<details data-key="${from} ${to} ${first.run.began}"><summary><div>${tr("{a} to {b}", { a: `<b>${clockAt(first.leave)}</b>`, b: `<b>${clockAt(last.arrive)}</b>` })} <span>${tr("{n} min", { n: Math.round((last.arrive - first.leave) / 60) })}${rides.length > 1 ? `, ${tr(rides.length > 2 ? "{n} changes" : "1 change", { n: rides.length - 1 })}` : ""}</span></div></summary>${rides.map((r, i) => this.ride(r, now, i > 0)).join("")}</details>`;
    });
    return `<p class="kind">${later ? tr("No trains in this hour. The next one:") : tr(trips.length > 1 ? "{n} trains. Tap one for its stops." : "1 train. Tap it for its stops.", { n: trips.length })}</p>${rows.join("")}`;
  }

  /** One train of a journey, with the stops on the way. */
  private ride(r: Ride, now: number, change: boolean): string {
    const { line } = r.from;
    const calls = this.tables.find((t) => t.line === line)!.calls[r.dir];
    const [a, b] = [r.from.index, r.to.index].sort((x, y) => x - y);
    const on = line.stations.slice(a, b + 1);
    if (r.dir < 0) on.reverse();
    const t = r.run.train;
    const begun = (((now - t.since - r.run.began) % 86400) + 86400) % 86400;
    const running = t.running && t.dir === r.dir && (begun < 5 || begun > 86395);
    return `<p class="way"><i class="dot" style="--c:${line.colour}"></i>${tr(change ? "Change to the {line} to <b>{end}</b>" : "{line} to <b>{end}</b>", { line: ln(line), end: brief(terminus(r.from, r.dir)) })}</p>
      <ol class="stops" style="--c:${line.colour}">${on.map((s) => {
        const c = calls.find((x) => x.station === s);
        return `<li${c ? "" : ' class="skip"'}><span>${nm(s)}</span><b>${c ? clockAt(r.run.began + (s === r.from ? c.depart : c.arrive)) : tr("Doesn't stop")}</b></li>`;
      }).join("")}</ol>${running ? `<button type="button" data-train="${t.id}">${tr("Track this train")}</button>` : ""}`;
  }

  /** Every running train, to pick one to follow. */
  private trainList(): string {
    const way = $<HTMLSelectElement>("#track-way").value;
    const groups = this.tables.flatMap((t) => ([1, -1] as const).filter((dir) => !way || way === `${t.line.id}${dir}`).map((dir) => {
      const end = terminus(t.line.stations[0], dir);
      const list = t.trains.filter((x) => x.running && x.to === end).sort((a, b) => a.endIn - b.endIn);
      return list.length ? `<section data-key="${t.line.id}${dir}"><p class="way"><i class="dot" style="--c:${t.line.colour}"></i>${tr("{line} to <b>{end}</b>", { line: ln(t.line), end: brief(end) })}</p>${list.map((x) => `<button type="button" data-key="${x.id}" data-train="${x.id}" aria-pressed="${this.act.watching() === x}"><b>${x.phase === "moving" ? tr("Next stop {s}", { s: nm(x.next) }) : tr("At {s}", { s: nm(x.last) })}</b><span>${x.phase === "turning" ? tr("Turning round") : x.next === x.last ? tr("Trip ends here") : `${x.phase === "moving" ? "" : `${tr("Next stop {s}", { s: nm(x.next) })}, `}${minutes(x.nextIn)}`}</span>${x.since < 0 ? "" : `<span>${tr("Started from {s} at {t}", { s: brief(x.from), t: clockAt(this.clock.time + 86400 - x.since) })}</span>`}</button>`).join("")}</section>` : "";
    }));
    return groups.join("") || `<p>${tr("No trains now. Blue and Green run from about 5 AM to 11 PM, Yellow from 7 AM to 9 PM.")}</p>`;
  }

  /** Every station once, under the first of its lines. */
  private stationOptions(unopened: boolean): string {
    const seen = new Set<string>();
    return this.net.lines
      .map((l) => `<optgroup label="${ln(l)}">${l.stations.filter((s) => (s.stop || unopened) && !seen.has(s.id) && seen.add(s.id)).map((s) => `<option value="${s.id}"${s.stop ? "" : " disabled"}>${nm(s)}${s.stop ? "" : ` ${tr("(not open yet)")}`}</option>`).join("")}</optgroup>`)
      .join("");
  }

  /** Open the next trains, at the station already in view or the one the person started from. */
  private openNext(): void {
    const at = $<HTMLSelectElement>("#next-at");
    $<HTMLSelectElement>("#next-to").value = "";
    at.value = (this.picked && "station" in this.picked ? this.picked.station : at.value || this.start) ?? "";
    this.openTab("next");
    if (!at.value) at.focus();
  }

  /** The next five trains each way at a station. */
  private nextTrains(id: string): string {
    const here = this.net.byId.get(id)!.filter((s) => s.stop);
    if (!here.length) return `<p>${tr("Not open yet. Trains pass without stopping.")}</p>`;
    const now = this.clock.time;
    let running = false;
    const rows = here.flatMap((s) => ([1, -1] as const).map((dir) => {
      const all = this.tables.find((t) => t.line === s.line)!.next(s, dir, now, 5);
      if (!all.length) return "";
      const closed = all[0] > OVERNIGHT;
      running ||= !closed;
      const tonight = closed ? all : all.filter((t) => t < OVERNIGHT);
      const say = closed ? tr("First trains") : tonight.length < all.length ? tr("Last trains tonight") : "";
      return `<li><p><i class="dot" style="--c:${s.line.colour}"></i>${tr("{line} to <b>{end}</b>", { line: ln(s.line), end: brief(terminus(s, dir)) })}${say && ` <em>${say}</em>`}</p>
        <ol>${tonight.map((t) => `<li>${closed ? "" : `<b>${t < 45 ? tr("now") : tr("{n} min", { n: Math.round(t / 60) })}</b>`}<span>${clockAt(now + t)}</span></li>`).join("")}</ol></li>`;
    })).join("");
    return `<p class="kind">${tr(running ? "Next trains" : "No trains now. Blue and Green run from about 5 AM to 11 PM, Yellow from 7 AM to 9 PM.")}</p><ul class="next">${rows}</ul>`;
  }

  /** Open the ticket panel, asking only for what isn't known. */
  private openTicket(trip: { from?: string; to?: string }): void {
    const [from, to] = [$<HTMLSelectElement>("#from"), $<HTMLSelectElement>("#to")];
    this.start = trip.from ?? this.here ?? this.start;
    to.value = trip.to ?? "";
    this.openTab("ticket");
    this.askTrip();
    if (this.start && trip.to && this.start !== trip.to) this.showFare(this.start, trip.to);
    else (this.start ? to : from).focus();
  }

  /** The questions, before the ticket. */
  private askTrip(): void {
    const from = $<HTMLSelectElement>("#from");
    from.value = this.start ?? "";
    $("#trip-say").textContent = "";
    $("#known").hidden = !this.start;
    $("#ask-from").hidden = !!this.start;
    if (this.start) $("#known b").textContent = nameOf(this.net.byId.get(this.start)![0]);
    $("#trip").hidden = false;
    $("#fare").hidden = true;
  }

  /** The station the person said they are at, or the nearest one to them. Looking at other stations does not change it. */
  private here: string | null = null;

  /** The label at the top. Pressing it asks again. */
  private showHere(): void {
    const at = $("#at");
    at.hidden = !this.here;
    if (!this.here) return;
    const near = this.nearest?.id === this.here && this.nearest.km > AT;
    at.innerHTML = tr(near ? "Nearest to you: <b>{s} Metro</b>" : "You are at <b>{s} Metro</b>", { s: nm(this.net.byId.get(this.here)![0]) });
    at.title = tr("Change station");
    at.onclick = () => this.askWhere();
    this.drawn = "";
  }

  /** Ask where the person is, then open the nearest or chosen station. */
  askWhere(): void {
    const box = $<HTMLDialogElement>("#where");
    const say = (s: string) => ($("#where-say").textContent = s);
    const here = $<HTMLSelectElement>("#here");
    const locate = $<HTMLButtonElement>("#locate");
    here.innerHTML = this.stationOptions(false);
    if (this.here) here.value = this.here;
    locate.disabled = false;
    say("");
    const go = (id: string) => {
      box.close();
      this.start = this.here = id;
      this.showHere();
      $<HTMLSelectElement>("#next-at").value = id;
      void this.door?.then((d) => d.startAt(id));
      this.act.select({ station: id });
      this.act.flyToStation(id);
    };
    $("#pick").onsubmit = (e) => {
      e.preventDefault();
      this.nearest = null;
      go(here.value);
    };
    $("#skip").onclick = () => box.close();
    const failed = (s: string) => {
      locate.disabled = false;
      say(s);
      here.focus();
    };
    locate.onclick = () => {
      if (!navigator.geolocation) return failed(tr("This browser can't share your location. Choose your station instead."));
      locate.disabled = true;
      say(tr("Finding you…"));
      navigator.geolocation.getCurrentPosition(
        ({ coords }) => {
          // They may have picked a station or skipped while waiting.
          if (!box.open) return;
          const [x, z] = toXZ(coords.longitude, coords.latitude);
          let best = { id: "", km: Infinity };
          for (const l of this.net.lines)
            for (const s of l.stations) {
              const km = Math.hypot(s.x - x, s.z - z) / 1000;
              if (s.stop && km < best.km) best = { id: s.id, km };
            }
          if (best.km > FAR) return failed(tr("You are far from Chennai Metro. Choose a station to look around."));
          this.nearest = best;
          go(best.id);
        },
        (e) => box.open && failed(tr(e.code === e.PERMISSION_DENIED ? "Location is turned off for this page. Choose your station instead." : "Your location could not be found. Choose your station instead.")),
        { timeout: 10_000, maximumAge: 60_000 },
      );
    };
    box.showModal();
  }

  private readonly last: LastTrain;
  private door: Promise<Planner> | null = null;
  private planner: Planner | null = null;

  /** The start and end of a trip, above the options. Pressing one opens the planner at it. */
  private showAsk(): void {
    const [from, to] = this.planner?.ends ?? [this.here ? this.net.byId.get(this.here)![0] : null, null];
    for (const [id, s, ask] of [["#go-from b", from, tr("From where?")], ["#go-to b", to, tr("To where?")]] as const) if ($(id).textContent !== (s ? nameOf(s) : ask)) $(id).textContent = s ? nameOf(s) : ask;
  }

  private buses: Promise<Buses> | null = null;

  /** On a phone the bus panel is short, and pulls up by its handle or header. */
  private wirePull(): void {
    const [panel, pull] = [$("#bus"), $("#bus-pull")];
    let from: number | null = null;
    const grip = [pull, panel.querySelector("header")!];
    for (const e of grip) {
      e.addEventListener("pointerdown", (p) => (from = (p as PointerEvent).clientY));
      e.addEventListener("pointermove", (p) => {
        const by = from === null ? 0 : (p as PointerEvent).clientY - from;
        if (Math.abs(by) < 24) return;
        from = null;
        this.pullBus(by < 0);
      });
    }
    addEventListener("pointerup", () => setTimeout(() => (from = null)));
    // Not after a drag, which has already moved it.
    pull.onclick = (e) => (from !== null || !e.detail) && this.pullBus(!panel.classList.contains("tall"));
    // The keyboard takes the lower half, and what is typed for shows above it.
    panel.addEventListener("focusin", (e) => (e.target as HTMLElement).matches("input") && this.pullBus(true));
  }

  private pullBus(up: boolean): void {
    $("#bus").classList.toggle("tall", up);
    $("#bus-pull").setAttribute("aria-expanded", String(up));
  }

  /** MTC's bus routes and live buses. */
  private async openBuses(part = this.onStreet ? "find" : ""): Promise<void> {
    this.goInside(null);
    this.openTab("bus", part);
    this.pullBus(false);
    const box = $("#bus-box");
    const open = () => document.body.dataset.tab === "bus";
    if (!this.buses) {
      box.textContent = tr("Loading…");
      this.buses = import("./bus.ts").then(({ Buses }) => Buses.load(`${import.meta.env.BASE_URL}data/`, box, this.net, this.tables, {
        now: () => this.clock.time,
        live: () => this.clock.live,
        day: () => chennaiDay(),
        clockAt,
        open,
        part: (p) => this.openTab("bus", p),
        drive: (route, look) => void this.act.play?.(route, look, () => void this.openBuses(document.body.dataset.part)).catch((e) => console.error(e)),
        draw: (show, fit) => open() && this.act.plan(show, fit ? this.planRoom() : undefined),
      }));
    }
    try {
      (await this.buses).show(document.body.dataset.part);
    } catch (e) {
      console.error(e);
      this.buses = null;
      box.textContent = tr("The bus routes could not load. Check your connection, then open this again.");
    }
  }

  /** Where to go back to once the bus is no longer tracked: the trip it was chosen for, by one way of travelling or all. */
  private tripBack: { only: 0 | 1 | 2 | null } | null = null;

  /** Track a bus from a list of those on their way. */
  async trackBus(name: string, id: string | null): Promise<void> {
    const trip = document.body.dataset.tab === "plan" ? { only: this.planner?.way ?? null } : null;
    await this.openBuses(this.onStreet ? "track" : "");
    this.tripBack = trip;
    $("#bus-back").hidden = !trip;
    (await this.buses)?.follow(name, id);
  }

  /** The trip planner. Its places and timetables load the first time it is opened. */
  async openPlan(end?: "from" | "to", stop?: StopAt, only?: 0 | 1 | 2 | null): Promise<void> {
    this.goInside(null);
    this.openTab("plan");
    const box = $("#door");
    if (!this.door) {
      box.textContent = tr("Loading…");
      this.door = import("./door.ts").then(({ Planner }) => Planner.load(`${import.meta.env.BASE_URL}data/`, box, this.net, this.tables, {
        now: () => this.clock.time,
        day: () => chennaiDay(),
        clockAt,
        far: FAR,
        here: this.here,
        last: (from, to, reach) => this.last.html(from, to, reach),
        ticket: (from, to) => this.openTicket({ from, to }),
        live: () => this.clock.live,
        track: (name, id) => void this.trackBus(name, id),
        draw: (show) => document.body.dataset.tab === "plan" && this.act.plan(show, this.planRoom()),
      }));
    }
    try {
      this.planner = await this.door;
      const ride = document.body.dataset.ride;
      this.planner.open(only !== undefined ? only : !this.onStreet ? null : ride === "bus" ? 0 : ride === "rail" ? 1 : 2, stop ? undefined : end);
      if (stop) this.planner.pick(stop, end);
    } catch (e) {
      console.error(e);
      this.door = null;
      box.textContent = tr("The trip planner could not load. Check your connection, then open this again.");
    }
  }

  private showFare(from: string, to: string) {
    const trip = planTrip(this.net, from, to);
    if (!trip) return;
    this.trip = { from, to };
    const name = (id: string) => nm(this.net.byId.get(id)![0]);
    const stripe = trip.legs.map((l) => `<i style="background:${l.from.line.colour};flex:${l.stops}"></i>`).join("");
    const box = $("#fare");
    box.innerHTML = `<div class="paper">
        <p class="top"><span>${tr("Chennai Metro 3D")}</span><span>${tr("Fare estimate")}</span></p>
        <dl class="ends"><dt>${tr("From")}</dt><dd>${name(from)}</dd><dt>${tr("To")}</dt><dd>${name(to)}</dd></dl>
        <p class="stripe" aria-hidden="true">${stripe}</p>
        <dl class="facts"><div><dt>${tr("Fare")}</dt><dd class="price">₹${trip.fare}</dd></div><div><dt>${tr("Time")}</dt><dd>${tr("{n} min", { n: trip.minutes })}</dd></div><div><dt>${tr("Distance")}</dt><dd>${tr("{n} km", { n: trip.km.toFixed(1) })}</dd></div><div><dt>${tr("Changes")}</dt><dd>${trip.legs.length - 1 || tr("None")}</dd></div></dl>
        <p class="stub">${tr("Not valid for travel. Buy tickets at the station.")}</p>
      </div>
      <h3>${tr("How to get there")}</h3>
      <ol class="steps">${this.directions(trip.legs).join("")}</ol>
      <button type="button" id="lifts-on" data-trip="lifts" aria-pressed="${this.stepFree}" aria-controls="lifts">${tr("Step-free route")}</button>
      <div id="lifts" aria-live="polite" hidden></div>
      ${this.last.html(from, to)}
      <div class="acts"><button type="button" class="primary" data-trip="new">${tr("New trip")}</button><button type="button" data-trip="back">${tr("Return trip")}</button>${voice.works ? `<button type="button" data-trip="listen">${tr("Listen")}</button>` : ""}</div>
      <p class="note">${tr("One adult, from Chennai Metro's fare table of 9 October 2026. Mobile QR tickets cost 20% less. Platform numbers are from its station pages, so check the signs on the day.")}</p>`;
    void this.showLifts();
    $("#trip").hidden = true;
    box.hidden = false;
    $("#ticket").scrollTop = 0;
  }

  /** Kept for the next trip too, once someone asks for it. */
  private stepFree = keep.get("lifts") === "on";
  private lifts: Promise<Lifts> | null = null;

  /** Where Chennai Metro lists lifts along the trip. The list loads the first time it is wanted. */
  private async showLifts(): Promise<void> {
    const box = $("#lifts");
    box.hidden = !this.stepFree;
    if (!this.stepFree || !this.trip) return;
    const { legs } = planTrip(this.net, this.trip.from, this.trip.to)!;
    if (!this.lifts) box.textContent = tr("Loading…");
    this.lifts ??= import("./lifts.ts").then(({ Lifts }) => Lifts.load(`${import.meta.env.BASE_URL}data/`));
    try {
      box.innerHTML = (await this.lifts).html(legs);
    } catch (e) {
      console.error(e);
      this.lifts = null;
      box.textContent = tr("The list of lifts could not load. Check your connection, then try again.");
    }
  }

  /** Board, change and get off, one step each, in a language. */
  private steps(legs: Trip["legs"], l: Lang): { title: string; text: string[]; stops: string; colours: [string, string] }[] {
    const t = (en: string, fill?: Record<string, string | number>) => say(l, en, fill);
    const nameHere = (s: Station) => h(nameIn(l, s));
    const way = (x: Trip["legs"][number]) => Math.sign(x.to.index - x.from.index);
    const out = legs.map((x, i) => {
      const go = platformOf(x.from, way(x));
      // At Central the Green Line starts from Platform 1 or 2.
      const any = go === null && x.from.id === "central" && x.from.line.id === "green";
      const platform = go && t(x.from.id !== "alandur" ? "Go to <b>Platform {n}</b>." : x.from.line.id === "green" ? "Go to <b>Platform {n}</b> on the upper level." : "Go to <b>Platform {n}</b> on the lower level.", { n: go });
      const end = terminus(x.from, way(x));
      const board = (to: boolean) => t(to ? "Board the <b>{line}</b> train towards <b>{end}</b> to reach <b>{to}</b>." : "Board the <b>{line}</b> train towards <b>{end}</b>.", { line: t(x.from.line.name), end: h(short(nameIn(l, end))), to: nameHere(x.to) });
      const stops = t(x.stops > 1 ? "{n} stops" : "1 stop", { n: x.stops });
      const last = legs[i - 1];
      if (!last) return { title: t("Start at {s}", { s: nameHere(x.from) }), text: [platform || t(any ? "Check the display for Platform 1 or 2." : "Follow the signs to the platform."), board(false)], stops, colours: [x.from.line.colour, ""] as [string, string] };
      const off = platformOf(last.to, way(last));
      const walk = platform || (any ? t("Go to the Green Line and check the display for Platform 1 or 2.") : t("Follow the signs to the {line}.", { line: t(x.from.line.name) }));
      return { title: t("Change at {s}", { s: nameHere(x.from) }), text: [off ? t("Get off on <b>Platform {n}</b>.", { n: off }) : t("Get off."), walk, board(end !== x.to)], stops, colours: [last.from.line.colour, x.from.line.colour] as [string, string] };
    });
    const end = legs[legs.length - 1].to;
    return [...out, { title: t("Get off at {s}", { s: nameHere(end) }), text: [], stops: "", colours: [end.line.colour, ""] }];
  }

  private directions(legs: Trip["legs"]): string[] {
    return this.steps(legs, current()).map(({ title, text, stops, colours: [a, b] }) => `<li${b ? ' class="change"' : ""} style="--c:${a}${b ? `;--c2:${b}` : ""}"><b class="do">${title}</b>${text.join(" ")}${stops ? `<span>${stops}</span>` : ""}</li>`);
  }

  /** The directions as plain words, to read aloud. */
  private spoken(): string {
    const trip = this.trip && planTrip(this.net, this.trip.from, this.trip.to);
    if (!trip) return "";
    const box = document.createElement("div");
    box.innerHTML = this.steps(trip.legs, voice.lang).map((s) => [`${s.title}.`, ...s.text, s.stops && `${s.stops}.`].join(" ")).join(" ");
    return box.textContent!.trim();
  }

  private wireControls(quality: Quality) {
    const time = () => (this.sinceText = 1);
    $("#live").onclick = () => (this.clock.goLive(), time());
    $("#pause").onclick = () => (this.clock.setPaused(!this.clock.paused), time());
    document.querySelectorAll<HTMLElement>("[data-speed]").forEach((b) => (b.onclick = () => (this.clock.setSpeed(Number(b.dataset.speed)), time())));
    $("#preview").onclick = () => {
      this.clock.setTime(9 * 3600);
      this.clock.setSpeed(1);
      time();
    };
    document.querySelectorAll<HTMLElement>("[data-light]").forEach((b) => {
      b.onclick = () => {
        press("[data-light]", (o) => o === b);
        this.act.light(b.dataset.light === "clock" ? "clock" : Number(b.dataset.light));
      };
    });
    const toggle = (id: string, run: (on: boolean) => void) => {
      const b = $(id);
      b.onclick = () => {
        const on = b.getAttribute("aria-pressed") !== "true";
        b.setAttribute("aria-pressed", String(on));
        run(on);
      };
    };
    toggle("#rain", (on) => this.act.rain(on));
    toggle("#traffic", (on) => this.act.traffic(on));
    toggle("#names", (on) => this.act.labels(on));
    for (const id of ["#show-bus", "#show-rail"]) toggle(id, () => this.showLines());
    toggle("#voice", (on) => {
      voice.on = on;
      if (!on) voice.stop();
      this.told = "";
      this.voiceNote();
    });
    toggle("#speed", (on) => ($("#debug").hidden = !on));
    document.querySelectorAll<HTMLElement>("[data-view]").forEach((b) => (b.onclick = () => this.act.view(b.dataset.view as MapKind)));
    $("#chip-close").onclick = () => ($("#chip").hidden = true);
    const q = $<HTMLSelectElement>("#quality");
    q.value = quality;
    q.onchange = () => this.act.quality(q.value as Quality);
    document.querySelectorAll<HTMLElement>("button[data-tab]").forEach((b) => (b.onclick = () => {
      const { tab, part = "" } = b.dataset;
      const open = document.body.dataset;
      // Closing the buses leaves them, so the options inside them only change what is shown.
      if (open.tab === tab && (tab === "bus" ? !part : open.part === part)) this.openTab("none");
      else if (b.dataset.tab === "ticket") this.openTicket({});
      else if (b.dataset.tab === "plan") void this.openPlan();
      else if (b.dataset.tab === "bus") void this.openBuses(part || undefined);
      else if (b.dataset.tab === "next") this.openNext();
      else if (b.dataset.tab === "future") void this.openFuture();
      else this.openTab(tab!, part);
    }));
  }

  /** The flat map is showing, by choice or while the city loads, or the street map. They have no 3D halls, so stations open as drawings. */
  simple(on: boolean, say: string, kind: MapKind = on ? "simple" : "3d"): void {
    document.body.classList.toggle("simple", on);
    document.body.classList.toggle("street", kind === "street");
    this.flat = on;
    this.notice = say;
    $("#chip-say").textContent = tr(say);
    $("#chip-3d").hidden = false;
    $("#chip").hidden = !say;
    if (this.below) this.goInside(this.below);
    if (on && document.body.dataset.tab === "map") this.openTab("none");
  }

  /** Bus roads and local train tracks, once loaded. */
  local: LocalPaths | null = null;
  private lines: LinesOn = { bus: true, rail: true };

  private showLines(): void {
    const on = (id: string) => $(id).getAttribute("aria-pressed") === "true";
    this.lines = { bus: on("#show-bus"), rail: on("#show-rail") };
    $("#key-bus").hidden = !this.lines.bus;
    $("#key-rail").hidden = !this.lines.rail;
    $("#key").hidden = !this.lines.bus && !this.lines.rail;
    this.act.lines(this.lines);
  }

  /** Pass on what was chosen in Filters while another map was showing. */
  settle(): void {
    const on = (id: string) => $(id).getAttribute("aria-pressed") === "true";
    this.act.rain(on("#rain"));
    this.act.traffic(on("#traffic"));
    this.act.labels(on("#names"));
    this.showLines();
    const light = $('[data-light][aria-pressed="true"]').dataset.light!;
    if (light !== "clock") this.act.light(Number(light));
    if (document.body.dataset.tab === "future" && this.future) this.act.future(this.future);
  }

  /** The 3D city is on its way. */
  loading(on: boolean, busy = "Loading the 3D city…"): void {
    document.body.classList.toggle("loading", on);
    if (on) this.notice = busy;
    $("#chip-say").textContent = tr(this.notice);
    $("#chip-3d").hidden = on;
    $("#chip").hidden = !on && !(document.body.classList.contains("simple") && this.notice);
    if (!on && this.notice === busy) $("#chip").hidden = true;
  }

  /** Without internet, what was opened before still works. */
  offline(on: boolean): void {
    const say = "No internet. The saved map and timetables still work. Live buses don't.";
    if (on) this.notice = say;
    else if (this.notice === say) this.notice = "";
    $("#chip-say").textContent = tr(this.notice);
    $("#chip-3d").hidden = false;
    $("#chip").hidden = !this.notice;
  }

  /** It takes long, perhaps because a download hangs: a fresh start keeps what has come already. */
  stuck(): void {
    $("#chip-say").textContent = tr("The connection is slow. You can wait, or try again.");
    $("#chip-3d").hidden = false;
  }

  progress(p: number): void {
    document.documentElement.style.setProperty("--p", String(p));
  }

  showQuality(q: Quality): void {
    $<HTMLSelectElement>("#quality").value = q;
  }

  private get onStreet(): boolean {
    return document.body.classList.contains("street");
  }

  /** What the bus panel was showing before Filters or the planner covered it. */
  private back: string | null = null;

  /** On phones one sheet shows at a time; wider screens have room for the panels side by side. */
  private get sheets(): boolean {
    return $("#tabs").offsetHeight > 0 || (this.onStreet && width() < 900);
  }

  private future: FutureShow | null = null;

  /** The Phase 2 lines show only while their panel is open. */
  private async openFuture(): Promise<void> {
    this.goInside(null);
    this.openTab("future");
    // Say how much of the screen the sheet covers first, so the lines are fitted above it.
    this.act.lift(this.lift());
    if (this.future) return this.act.future(this.future);
    try {
      const data = await loadFuture(`${import.meta.env.BASE_URL}data/`);
      this.future = { data, at: 0 };
    } catch (e) {
      console.error(e);
      $("#future-list").textContent = tr("The future lines could not load. Check your connection, then open this again.");
      return;
    }
    const slider = $<HTMLInputElement>("#year");
    slider.max = String(this.future.data.steps.length - 1);
    slider.disabled = false;
    slider.oninput = () => {
      this.future = { data: this.future!.data, at: this.future!.data.steps[Number(slider.value)].at };
      this.act.future(this.future);
      this.fillFuture();
    };
    this.fillFuture();
    if (document.body.dataset.tab === "future") this.act.future(this.future);
  }

  private fillFuture() {
    const { data, at } = this.future!;
    const step = data.steps.find((s) => s.at === at)!;
    const said = at ? tr("{when} (expected)", { when: tr(step.label) }) : tr("Today");
    $("#future-checked").textContent = tr("Dates checked {d}.", { d: tr(data.checked) });
    $("#future-when").textContent = said;
    $("#year").setAttribute("aria-valuetext", said);
    const open = data.sections.filter((s) => s.opens <= at);
    const km = open.reduce((n, s) => n + s.b - s.a, 0) / 1000;
    const known = new Set(this.net.lines.flatMap((l) => l.stations.map((s) => s.name)));
    const stops = new Set(stationsOf(data).filter((s) => data.info.get(s.id)!.opens <= at && !known.has(s.name)).map((s) => s.name)).size;
    $("#future-sum").textContent = at ? tr("{n} new stations and {km} km of new line would be open.", { n: stops, km: km.toFixed(0) }) : tr("Dashed lines are planned or under construction. Move the slider to see them open.");
    const row = (r: { opens: number; when: string; source: string }, colour: string, name: string, text: string) => `<li class="${r.opens <= at ? "on" : ""}" style="--c:${colour}"><b>${tr(name)}</b> ${text}<span>${tr(r.opens <= at ? "Open by then. Expected: {when}" : "Not open yet. Expected: {when}", { when: tr(r.when) })}</span><small>${h(r.source)}</small></li>`;
    const everyone = [...stationsOf(data), ...this.net.lines.flatMap((l) => l.stations)];
    const called = (name: string) => nm(everyone.find((s) => s.name === name)!);
    const rows = [...data.sections.map((s) => ({ opens: s.opens, html: row(s, s.line.colour, s.line.name, tr("{a} to {b}", { a: called(s.from), b: called(s.to) })) })), ...data.also.map((s) => ({ opens: s.opens, html: row(s, s.colour, s.name, tr(s.text)) }))];
    $("#future-list").innerHTML = rows.sort((a, b) => a.opens - b.opens).map((r) => r.html).join("");
  }

  /** A tap on the map: a train, an open station, or one that is not open yet. */
  /** A bus stop tapped while a trip is planned. */
  tapStop(s: StopAt): void {
    this.planner?.pick(s);
  }

  tap(p: Picked | Hit): void {
    if (p && "bus" in p) return void this.buses?.then((b) => b.track(p.bus));
    if (FLAT.includes(document.body.dataset.tab!)) return void (p && "station" in p && this.door?.then((d) => d.pick(p.station)));
    if (!p || !("station" in p) || !isFuture(p.station)) return this.act.select(p);
    const { data } = this.future!;
    const s = data.net.byId.get(p.station)![0];
    const i = data.info.get(p.station)!;
    const lines = data.net.lines.filter((l) => l.stations.some((x) => x.name === s.name)).map((l) => l.name);
    const other = nameIn(current() === "ta" ? "en" : "ta", s);
    $("#future-at").innerHTML = `<h3>${nm(s)}</h3>${other === nameOf(s) ? "" : `<p lang="${current() === "ta" ? "en" : "ta"}">${h(other)}</p>`}<p><i class="dot" style="--c:${s.line.colour}"></i>${tr(s.underground ? "{lines}, underground" : "{lines}, elevated", { lines: lines.map((l) => tr(l)).join(", ") })}</p><p>${tr("Not open yet. Expected: {when}", { when: tr(i.when) })}</p>${i.approx ? `<p class="note">${tr("The position on this map is approximate.")}</p>` : ""}`;
    $("#future-at").hidden = false;
    $("#future").scrollTop = 0;
  }

  private openTab(tab: string, part = "") {
    const { tab: was, part: before } = document.body.dataset;
    // On the street map, closing Filters or the planner goes back to the buses they were opened from.
    if (was === "bus" && ["view", "plan"].includes(tab) && this.onStreet) this.back = before!;
    else if (this.back !== null && was !== "bus") {
      const back = this.back;
      this.back = null;
      if (tab === "none" && !this.picked) return void this.openBuses(back);
    }
    if (document.body.dataset.tab === "future" && tab !== "future") {
      this.act.future(null);
      $("#future-at").hidden = true;
    }
    // Another part of the buses still belongs to the trip.
    if (tab !== "bus") {
      this.tripBack = null;
      $("#bus-back").hidden = true;
    }
    Object.assign(document.body.dataset, { tab, part });
    if (FLAT.includes(was!) && !FLAT.includes(tab)) this.act.plan(null);
    this.sinceText = 1; // draw the map at once
    document.querySelectorAll<HTMLElement>("button[data-tab]").forEach((b) => b.setAttribute("aria-expanded", String(b.dataset.tab === tab && (b.dataset.part ?? "") === part)));
    // Closing a sheet brings back the card it covered.
    if (this.sheets) this.card.hidden = tab !== "none" || !this.picked;
  }

  /** How many local trains run, while only those are looked at. */
  locals: () => number | null = () => null;

  /** A card is open. */
  get shown(): boolean {
    return !this.card.hidden;
  }

  /** Show a train or station, or close the card. */
  show(p: Picked): void {
    this.picked = p;
    if (p && this.sheets) this.openTab("none");
    if (p && "station" in p) $<HTMLSelectElement>("#next-at").value = p.station;
    this.card.hidden = !p;
    this.card.scrollTop = 0;
    const here = p && "station" in p ? this.net.byId.get(p.station)! : [];
    this.goInside(here.some((s) => s.underground && s.stop) ? here : null);
    if (p) this.fillCard();
  }

  /** Set while a station covers the city, so the city needn't be drawn. */
  get inside(): "flat" | "hall" | null {
    // The control room covers everything too.
    return this.control?.open ? "flat" : this.below && (this.flat ? "flat" : "hall");
  }

  /** The trip planner or the bus screen is open. Its flat map covers the 3D city, which need not be drawn. The street map shows trips and buses itself. */
  get planning(): boolean {
    return FLAT.includes(document.body.dataset.tab!) && !this.onStreet;
  }

  /** The part of the screen the open panel leaves free for the flat map. */
  private planRoom(): Room {
    const [top, panel] = [boxOf($("#top")), boxOf($(`#${document.body.dataset.tab}`))];
    const foot = height() - $("#credits").offsetHeight;
    // Beside the panel where there is width for both, else above it.
    if (panel.width < width() * 0.6) return panel.left > width() / 3 ? { x: 0, y: top.bottom, w: panel.left, h: foot - top.bottom } : { x: panel.right, y: 0, w: width() - panel.right, h: foot };
    return { x: 0, y: top.bottom, w: width(), h: panel.top - top.bottom };
  }

  private stops(): Station[] {
    return this.below!.filter((s) => s.underground && s.stop).sort((a, b) => b.rail - a.rail);
  }

  private standAt(s: Station, dir: 1 | -1) {
    this.spot = { s, dir };
    if (!this.flat) this.act.hall(s, dir);
    this.sinceText = 1;
  }

  private goInside(here: Station[] | null) {
    this.below = here;
    this.spot = null;
    document.body.classList.toggle("inside", !!here);
    $("#inside").hidden = !here;
    $("#inside").classList.toggle("flat", this.flat);
    $("#flat").textContent = tr(this.flat ? "3D view" : "2D view");
    if (here) {
      const [s] = this.stops();
      this.standAt(s, terminus(s, 1) === s ? -1 : 1);
    }
    this.drawn = "";
    this.sinceText = 1;
  }

  /** The part of the screen the panels leave free, or null while a sheet covers the card. */
  private room(): Room | null {
    const [top, card] = [boxOf($("#top")), boxOf(this.card)];
    if (!this.sheets) {
      const y = Math.max(8, boxOf($("#at")).bottom);
      return { x: top.right, y, w: (card.width ? card.left : boxOf($("#map")).left) - top.right, h: height() - $("#credits").offsetHeight - 4 - y };
    }
    if (!card.width) return null;
    const beside = card.left > width() / 3;
    return { x: 0, y: top.bottom + 4, w: beside ? card.left : width(), h: (beside ? boxOf($("#credits")).top : card.top) - top.bottom - 8 };
  }

  private drawInside() {
    if (!this.below) return;
    const room = this.room();
    const key = room && JSON.stringify([this.below[0].id, room, width(), height()]);
    if (room && key && key !== this.drawn) {
      this.drawn = key;
      const acts = $("#inside-acts");
      const list = $("#platforms");
      acts.style.cssText = `top:${room.y + 4}px;right:${width() - room.x - room.w + 8}px`;
      list.style.cssText = `left:${room.x + 8}px;width:${room.w - 16}px;bottom:${height() - room.y - room.h + 8}px`;
      if (this.flat) this.cut.draw(this.below, room, brief, h);
      else {
        const top = acts.offsetHeight + 8;
        this.act.room({ ...room, y: room.y + top, h: Math.max(60, room.h - top - list.offsetHeight - 16) });
      }
    }
    const hour = this.clock.time / 3600;
    $("#inside").classList.toggle("night", hour < 6 || hour > 18.4);
    if (this.flat) return this.cut.boards((s, to) => this.nextTimes(s, to, width() < (current() === "ta" ? 500 : 360) ? 1 : width() < 500 ? 2 : 3) || tr("No trains now"));
    const rows = this.stops().flatMap((s) => ([1, -1] as const).map((dir) => ({ s, dir, to: this.towards(s, dir) })));
    const html = rows.map(({ s, dir, to }) => {
      const on = this.spot!.s === s && this.spot!.dir === dir;
      return `<button type="button" data-line="${s.line.id}" data-dir="${dir}" aria-pressed="${on}" style="--c:${s.line.colour}"><b>${h(to)}</b><span>${this.doing(s, dir)}</span></button>`;
    }).join("");
    const box = $("#platforms");
    morph(box, html);
    const tall = `${box.offsetHeight}`;
    if (box.dataset.tall !== tall) {
      box.dataset.tall = tall;
      this.drawn = "";
      this.sinceText = 1;
    }
    const { s } = this.spot!;
    this.act.boards(([1, -1] as const).map((dir) => {
      const times = terminus(s, dir) === s ? "" : this.nextTimes(s, terminus(s, dir));
      return { to: terminus(s, dir) === s ? tr("Trains end here") : tr("To {s}", { s: short(nameOf(terminus(s, dir))) }), platform: platformOf(s, dir), times: times ? tr("Next: {t}", { t: times }) : "" };
    }));
  }

  private towards(s: Station, dir: 1 | -1): string {
    if (terminus(s, dir) === s) return tr("Trains end here");
    const n = platformOf(s, dir);
    // Phones have no room for the number; the board in the hall shows it.
    const end = short(nameOf(terminus(s, dir)));
    return n && width() > 480 ? tr("Platform {n} to {s}", { n, s: end }) : tr("To {s}", { s: end });
  }

  /** What is happening at a platform now, in a few words. */
  private doing(s: Station, dir: 1 | -1): string {
    const t = this.tables.find((x) => x.line === s.line)!.trains.filter((x) => x.running && x.dir === dir && Math.abs(x.d - s.d) < 700).sort((a, b) => Math.abs(a.d - s.d) - Math.abs(b.d - s.d))[0];
    const past = t ? (t.d - s.d) * dir : 0;
    if (t && Math.abs(past) < 1 && t.phase !== "moving") return t.door > 0.9 ? tr("Doors open") : tr("Train waiting");
    if (t && past < 0 && t.next === s && t.nextIn < 40) return tr("Train arriving");
    if (t && past > 0 && past < 160 && t.phase === "moving") return tr("Train leaving");
    if (terminus(s, dir) === s) return tr("Waiting for a train");
    const next = this.nextTimes(s, terminus(s, dir), 1);
    return next ? (next === tr("now") ? tr("Train due now") : tr("Next train in {t}", { t: next })) : tr("No trains now");
  }

  /** Such as "now, 6, 12 min", or nothing when no train is due. */
  private nextTimes(s: Station, to: Station, count = 3): string {
    const next = this.tables.find((t) => t.line === s.line)!.next(s, to === terminus(s, 1) ? 1 : -1, this.clock.time, count).filter((t) => t < OVERNIGHT);
    const times = next.map((t) => (t < 45 ? tr("now") : String(Math.round(t / 60))));
    if (!times.length) return "";
    return times[times.length - 1] === tr("now") ? times.join(", ") : tr("{n} min", { n: times.join(", ") });
  }

  private fillCard() {
    const p = this.picked;
    if (!p) return;
    if ("train" in p) {
      if (!p.train.running) return this.act.select(null);
      {
      morph(this.card, this.trainCard(p.train));
      this.showStop(p.train);
    }
    } else morph(this.card, this.stationCard(p.station));
  }

  /** Bring the train's place in its list of stops into view when it moves on. */
  private showStop(t: TrainState): void {
    const list = this.card.querySelector<HTMLElement>(".run .stops");
    const row = list?.querySelector<HTMLElement>(".here, .soon");
    const key = `${t.id} ${t.to.id} ${row?.innerText.split("\n")[0]}`;
    if (!list?.offsetHeight || !row || list.dataset.at === key) return;
    list.dataset.at = key;
    list.scrollTop = row.offsetTop - list.offsetTop - 34;
  }

  /** Every stop of a train's trip: passed, here, and still to come. */
  private stopList(t: TrainState): string {
    const calls = this.tables.find((x) => x.line === t.line)!.calls[t.to.d > t.from.d ? 1 : -1];
    const began = this.clock.time - t.since;
    const on = t.line.stations.filter((s) => s.index >= Math.min(t.from.index, t.to.index) && s.index <= Math.max(t.from.index, t.to.index));
    if (t.to.index < t.from.index) on.reverse();
    let soon = false;
    return on.map((s) => {
      const c = calls.find((x) => x.station === s);
      if (!c) return `<li class="skip"><span>${nm(s)}</span><b>${tr("Doesn't stop")}</b></li>`;
      const others = this.net.byId.get(s.id)!.filter((o) => o.line !== t.line && o.stop).map((o) => ln(o.line));
      const here = t.phase === "stopped" && t.last === s;
      const past = !here && t.since > c.arrive;
      const next = !here && !past && !soon;
      soon ||= next;
      return `<li class="${here ? "here" : past ? "past" : next ? "soon" : ""}"><span>${nm(s)}${others.length ? `<small>${tr("Change for the {line}", { line: others.join(", ") })}</small>` : ""}</span><i>${here ? tr("Here now") : past ? tr("Passed") : minutes(c.arrive - t.since)}</i><b>${clockAt(began + c.arrive)}</b></li>`;
    }).join("");
  }

  private trainCard(t: TrainState): string {
    const { line } = t;
    const span = Math.abs(t.to.d - t.from.d);
    const done = Math.max(0, Math.min(1, Math.abs(t.d - t.from.d) / span));
    const ahead = (s: Station) => (s.d - t.d) * t.dir > -50;
    const joins = line.stations.filter((s) => s.stop && ahead(s) && s !== t.last && this.net.byId.get(s.id)!.length > 1);
    const status = t.phase === "turning" ? tr("Turning round for its next trip") : t.phase === "stopped" ? tr("Stopped at {s}", { s: nm(t.last) }) : tr("Moving, {n} km/h", { n: Math.round(Math.abs(t.v) * 3.6) });
    const watching = this.act.watching() === t;
    return `<header><div><p class="kind"><i class="dot" style="--c:${line.colour}"></i>${tr("{line} train {n}", { line: ln(line), n: t.id.split(" ")[1] })}</p>
      <h2>${tr("{a} to {b}", { a: brief(t.from), b: brief(t.to) })}</h2></div><button type="button" class="close" data-act="close" aria-label="${tr("Close")}">✕</button></header>
      <p>${status}</p>
      <div class="route" style="--c:${line.colour}"><i style="transform:scaleX(${done.toFixed(2)})"></i></div>
      <dl><dt>${tr("Next stop")}<b>${nm(t.next)}</b></dt><dd>${minutes(t.nextIn)}</dd>
      ${t.next === t.to ? "" : `<dt class="brief-row">${tr("Last stop")}<b>${nm(t.to)}</b></dt><dd class="brief-row">${minutes(t.endIn)}</dd>`}
      ${joins.map((s) => `<dt class="brief-row">${tr("Change for the {line}", { line: this.net.byId.get(s.id)!.filter((o) => o.line !== line).map((o) => ln(o.line)).join(", ") })}<b>${nm(s)}</b></dt><dd class="brief-row">${minutes(this.reach(t, s))}</dd>`).join("")}</dl>
      <div class="acts"><button type="button" class="primary" data-act="${watching ? "release" : "follow"}">${tr(watching ? "Stop following" : "Follow train")}</button><button type="button" data-act="cab">${tr("Cab view")}</button><button type="button" data-act="next">${tr("Next train")}</button></div>
      <details class="run"${this.sheets ? "" : " open"}><summary>${tr("All stops and times")}</summary><ol class="stops" style="--c:${line.colour}">${this.stopList(t)}</ol></details>
      <p class="note">${tr("Timetable estimate, not live tracking.")}</p>`;
  }

  /** Seconds until a train calls at a station ahead of it. */
  private reach(t: TrainState, s: Station): number {
    const calls = this.tables.find((x) => x.line === t.line)!.calls[t.to.d > t.from.d ? 1 : -1];
    return Math.max(0, t.endIn - (calls[calls.length - 1].arrive - calls.find((c) => c.station === s)!.arrive));
  }

  private stationCard(id: string): string {
    const here = this.net.byId.get(id)!;
    const [s] = here;
    return `<header><div><p class="kind">${here.map((x) => `<i class="dot" style="--c:${x.line.colour}"></i>`).join("")}${here.length > 1 ? tr("Change lines here") : tr(s.underground ? "{line}, underground" : "{line}, elevated", { line: ln(s.line) })}</p>
      <h2>${nm(s)}</h2>${s.nameTa ? `<p class="also" lang="${current() === "ta" ? "en" : "ta"}">${h(nameIn(current() === "ta" ? "en" : "ta", s))}</p>` : ""}</div><button type="button" class="close" data-act="close" aria-label="${tr("Close")}">✕</button></header>
      ${this.nearest?.id === id ? `<p class="near">${tr("Nearest to you, about {d} away in a straight line", { d: this.nearest.km < 1 ? tr("{n} m", { n: Math.max(1, Math.round(this.nearest.km * 10)) * 100 }) : tr("{n} km", { n: this.nearest.km.toFixed(1) }) })}</p>` : ""}
      <div class="more">${this.nextTrains(id)}</div>
      ${here.some((x) => x.stop) ? `<div class="acts"><button type="button" class="primary" data-act="from">${tr("Ticket from here")}</button><button type="button" data-act="to">${tr("Ticket to here")}</button><button type="button" class="brief" data-act="trains">${tr("Next 5 trains")}</button>${!this.below && here.some((x) => x.underground && x.stop) ? `<button type="button" data-act="inside">${tr("See inside")}</button>` : ""}</div>` : ""}
      <p class="note more">${tr("Timetable estimate, not live tracking.")}</p>`;
  }

  private onCard(e: MouseEvent) {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    const p = this.picked;
    if (!act || !p) return;
    if (act === "close") return this.act.select(null);
    if (act === "inside" && "station" in p) {
      this.goInside(this.net.byId.get(p.station)!);
      return this.fillCard();
    }
    if (act === "trains") return this.openNext();
    if ("station" in p) {
      this.openTicket({ [act]: p.station });
      return;
    }
    if (act === "follow") this.act.follow(p.train);
    else if (act === "cab") this.act.cab(p.train);
    else if (act === "release") this.act.release();
    else if (act === "next") {
      const list = this.tables.flatMap((t) => t.trains).filter((t) => t.running);
      const n = list[(list.indexOf(p.train) + 1) % list.length];
      this.act.select({ train: n });
      this.act.follow(n);
      return;
    }
    this.fillCard();
  }

  private wireMap() {
    this.mini.onclick = (e) => {
      const r = boxOf(this.mini);
      const [px, py] = [spot(e).x - r.left, spot(e).y - r.top];
      let best: Station | null = null;
      let near = 14;
      for (const l of this.net.lines)
        for (const s of l.stations) {
          const [x, y] = this.project(s.x, s.z, r.width, r.height);
          const d = Math.hypot(x - px, y - py);
          if (d < near) [near, best] = [d, s];
        }
      if (best) {
        this.act.select({ station: best.id });
        this.act.flyToStation(best.id);
      } else {
        const { k, ox, oz } = this.scale(r.width, r.height);
        this.goInside(null);
        this.act.flyTo((px - ox) / k, (py - oz) / k);
      }
    };
    $("#whole").onclick = () => {
      this.goInside(null);
      this.act.wholeCity();
    };
    $("#back").onclick = () => this.goInside(null);
    // A press on a button is not the start of a look around.
    for (const id of ["#inside-acts", "#platforms"]) $(id).addEventListener("pointerdown", (e) => e.stopPropagation());
    $("#flat").onclick = () => {
      this.flat = !this.flat;
      this.goInside(this.below);
    };
    $("#platforms").onclick = (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>("button");
      if (b) this.standAt(this.stops().find((s) => s.line.id === b.dataset.line)!, Number(b.dataset.dir) as 1 | -1);
    };
  }

  private scale(w: number, ht: number) {
    const b = this.bounds;
    const pad = 16;
    const k = Math.min((w - pad * 2) / (b.x1 - b.x0), (ht - pad * 2) / (b.z1 - b.z0));
    return { k, ox: w / 2 - ((b.x0 + b.x1) / 2) * k, oz: ht / 2 - ((b.z0 + b.z1) / 2) * k };
  }

  private project(x: number, z: number, w: number, ht: number): [number, number] {
    const { k, ox, oz } = this.scale(w, ht);
    return [ox + x * k, oz + z * k];
  }

  private drawMap() {
    const [w, ht] = [this.mini.clientWidth, this.mini.clientHeight];
    if (!w) return;
    const dpr = Math.min(2, devicePixelRatio);
    if (this.mini.width !== Math.round(w * dpr) || this.mini.height !== Math.round(ht * dpr)) {
      this.mini.width = Math.round(w * dpr);
      this.mini.height = Math.round(ht * dpr);
    }
    const c = this.mini.getContext("2d")!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, ht);
    const at = (x: number, z: number) => this.project(x, z, w, ht);
    this.local?.draw(c, this.lines, dpr, this.scale(w, ht).k, at(0, 0), 0.8);
    drawNetwork(c, this.net, this.tables, at, 1, this.picked && "train" in this.picked ? this.picked.train : null);
    const e = this.act.eye();
    const [x, y] = at(e.fx, e.fz);
    c.save();
    c.translate(x, y);
    c.rotate(Math.atan2(e.fz - e.z, e.fx - e.x));
    c.fillStyle = "#ffffff";
    c.beginPath();
    c.moveTo(8, 0);
    c.lineTo(-5, 5);
    c.lineTo(-2, 0);
    c.lineTo(-5, -5);
    c.fill();
    c.restore();
  }

  /** How far the open sheet pushes the middle of the free view up, in pixels. Zero where panels sit at the sides. */
  private lift(): number {
    if (!this.sheets) return 0;
    const sheet = this.card.hidden ? ["#ticket", "#next", "#track", "#map", "#future", "#rail"].map((id) => $(id)).find((e) => e.offsetHeight) : this.card;
    // A sheet at the side leaves the middle free.
    if (!sheet || boxOf(sheet).width < width() / 2) return 0;
    const middle = (boxOf($("#top")).bottom + boxOf(sheet).top) / 2;
    return Math.max(0, height() / 2 - middle);
  }

  update(dt: number): void {
    if (this.below && this.flat) this.cut.move(this.tables);
    this.sinceText += dt;
    if (this.sinceText < 0.25) return;
    this.sinceText = 0;
    this.act.lift(this.lift());
    this.announce();
    this.showAsk();
    const s = this.clock.time;
    $("#clock time").textContent = clockAt(s);
    $("#mode").textContent = this.clock.live ? tr("Now") : this.clock.paused ? tr("Paused") : this.clock.speed === 1 ? "" : `${this.clock.speed}x`;
    const c = this.clock;
    press("#live", () => c.live);
    press("#pause", () => c.paused);
    press("[data-speed]", (b) => !c.live && !c.paused && Number(b.dataset.speed) === c.speed);
    const counts = this.tables.map((t) => t.trains.filter((x) => x.running).length);
    const total = counts.reduce((a, b) => a + b, 0);
    $("#total").textContent = String(total);
    const local = this.locals();
    if (local !== null) $("#total").textContent = String(local);
    const list = local !== null ? `<li><i class="dot" style="--c:#9a7cf0"></i>${tr("Local trains")}</li>` : this.net.lines.map((l, i) => `<li><i class="dot" style="--c:${l.colour}"></i>${tr(l.name.split(" ")[0])} ${counts[i]}</li>`).join("");
    if ($("#per-line").dataset.html !== list) $("#per-line").innerHTML = $("#per-line").dataset.html = list;
    $("#closed").hidden = total > 0 || (s >= SERVICE_START && s <= SERVICE_END);
    if (!this.card.hidden) this.fillCard();
    const tab = document.body.dataset.tab;
    const note = `<p class="note">${tr("Timetable estimate, not live tracking.")}</p>`;
    if (tab === "next") {
      const [at, to] = [$<HTMLSelectElement>("#next-at").value, $<HTMLSelectElement>("#next-to").value];
      $("#ask-when").hidden = !to;
      morph($("#next-list"), !at ? "" : (to ? this.journeys(at, to) : this.nextTrains(at)) + note);
    } else if (tab === "track") morph($("#track-list"), this.trainList() + note);
    this.drawInside();
    this.drawMap();
  }
}
