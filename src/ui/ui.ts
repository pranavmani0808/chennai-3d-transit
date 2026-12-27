import type { Network, Station } from "../sim/network.ts";
import type { SimClock } from "../sim/clock.ts";
import { toXZ } from "../sim/geo.ts";
import { platformOf, terminus } from "../sim/platforms.ts";
import { planTrip, type Trip } from "../sim/fares.ts";
import { SERVICE_END, SERVICE_START, type LineTimetable, type TrainState } from "../sim/timetable.ts";
import { Inside, type Room } from "./inside.ts";
import type { Quality } from "../render/env.ts";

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
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const minutes = (s: number) => (s < 45 ? "less than 1 min" : `${Math.round(s / 60)} min`);
const short = (name: string) => name.replace(/^Chennai International /, "").replace(/ Metro$/, "");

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
    new ResizeObserver(() => document.documentElement.style.setProperty("--foot", `${foot.offsetHeight}px`)).observe(foot);
    this.wireTicket();
    this.wireControls(quality);
    this.wireMap();
    this.card.addEventListener("click", (e) => this.onCard(e));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.act.select(null);
    });
  }

  private wireTicket() {
    const [from, to] = [$<HTMLSelectElement>("#from"), $<HTMLSelectElement>("#to")];
    const options = this.net.lines
      .map((l) => `<optgroup label="${l.name}">${l.stations.map((s) => `<option value="${s.id}"${s.stop ? "" : " disabled"}>${h(s.name)}${s.stop ? "" : " (not open yet)"}</option>`).join("")}</optgroup>`)
      .join("");
    from.innerHTML = to.innerHTML = `<option value="">Choose a station</option>${options}`;
    $("#ticket-close").onclick = () => this.openTab("none");
    $("#change-from").onclick = () => {
      this.start = null;
      this.askTrip();
      from.focus();
    };
    $("#trip").onsubmit = (e) => {
      e.preventDefault();
      const missing = !from.value ? from : !to.value ? to : null;
      $("#trip-say").textContent = missing ? "Choose a station." : from.value === to.value ? "Choose two different stations." : "";
      if (missing) return missing.focus();
      if (from.value !== to.value) this.showFare(from.value, to.value);
    };
    $("#fare").addEventListener("click", (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>("[data-trip]")?.dataset.trip;
      if (act === "back") {
        [from.value, to.value] = [to.value, from.value];
        this.showFare(from.value, to.value);
      } else if (act === "new") {
        to.value = "";
        this.askTrip();
        to.focus();
      }
    });
  }

  /** Open the ticket panel, asking only for what isn't known. */
  private openTicket(trip: { from?: string; to?: string }): void {
    const [from, to] = [$<HTMLSelectElement>("#from"), $<HTMLSelectElement>("#to")];
    if (trip.from) this.start = trip.from;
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
    if (this.start) $("#known b").textContent = this.net.byId.get(this.start)![0].name;
    $("#trip").hidden = false;
    $("#fare").hidden = true;
  }

  /** Ask where the person is, then open the nearest or chosen station. */
  askWhere(): void {
    const box = $<HTMLDialogElement>("#where");
    const say = (s: string) => ($("#where-say").textContent = s);
    const here = $<HTMLSelectElement>("#here");
    const locate = $<HTMLButtonElement>("#locate");
    const seen = new Set<string>();
    here.innerHTML = this.net.lines
      .map((l) => `<optgroup label="${l.name}">${l.stations.filter((s) => s.stop && !seen.has(s.id) && seen.add(s.id)).map((s) => `<option value="${s.id}">${h(s.name)}</option>`).join("")}</optgroup>`)
      .join("");
    const go = (id: string) => {
      box.close();
      this.start = id;
      this.act.select({ station: id });
      this.act.flyToStation(id);
    };
    $("#pick").onsubmit = (e) => {
      e.preventDefault();
      go(here.value);
    };
    $("#skip").onclick = () => box.close();
    const failed = (s: string) => {
      locate.disabled = false;
      say(s);
      here.focus();
    };
    locate.onclick = () => {
      if (!navigator.geolocation) return failed("This browser can't share your location. Choose your station instead.");
      locate.disabled = true;
      say("Finding you…");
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
          if (best.km > FAR) return failed("You are far from Chennai Metro. Choose a station to look around.");
          this.nearest = best;
          go(best.id);
        },
        (e) => box.open && failed(e.code === e.PERMISSION_DENIED ? "Location is turned off for this page. Choose your station instead." : "Your location could not be found. Choose your station instead."),
        { timeout: 10_000, maximumAge: 60_000 },
      );
    };
    box.showModal();
  }

  private showFare(from: string, to: string) {
    const trip = planTrip(this.net, from, to);
    if (!trip) return;
    const name = (id: string) => h(this.net.byId.get(id)![0].name);
    const stripe = trip.legs.map((l) => `<i style="background:${l.from.line.colour};flex:${l.stops}"></i>`).join("");
    const box = $("#fare");
    box.innerHTML = `<div class="paper">
        <p class="top"><span>Chennai Metro 3D</span><span>Fare estimate</span></p>
        <dl class="ends"><dt>From</dt><dd>${name(from)}</dd><dt>To</dt><dd>${name(to)}</dd></dl>
        <p class="stripe" aria-hidden="true">${stripe}</p>
        <dl class="facts"><div><dt>Fare</dt><dd class="price">₹${trip.fare}</dd></div><div><dt>Time</dt><dd>${trip.minutes} min</dd></div><div><dt>Distance</dt><dd>${trip.km.toFixed(1)} km</dd></div><div><dt>Changes</dt><dd>${trip.legs.length - 1 || "None"}</dd></div></dl>
        <p class="stub">Not valid for travel. Buy tickets at the station.</p>
      </div>
      <h3>How to get there</h3>
      <ol class="steps">${this.directions(trip.legs).join("")}</ol>
      <div class="acts"><button type="button" class="primary" data-trip="new">New trip</button><button type="button" data-trip="back">Return trip</button></div>
      <p class="note">One adult, full fare by distance. Mobile QR tickets are reported to cost 20% less. Platform numbers come from public guides, so check the station signs.</p>`;
    $("#trip").hidden = true;
    box.hidden = false;
    $("#ticket").scrollTop = 0;
  }

  /** Board, change and get off, one step each. */
  private directions(legs: Trip["legs"]): string[] {
    const end = legs[legs.length - 1].to;
    const way = (l: Trip["legs"][number]) => Math.sign(l.to.index - l.from.index);
    const train = (l: Trip["legs"][number]) => `<b>${l.from.line.name}</b> train towards <b>${h(short(terminus(l.from, way(l)).name))}</b>`;
    const ride = (l: Trip["legs"][number]) => `${l.stops} stop${l.stops > 1 ? "s" : ""}`;
    const out = legs.map((l, i) => {
      const go = platformOf(l.from, way(l));
      // At Central the Green Line starts from any of its four platforms.
      const any = go === null && l.from.id === "central" && l.from.line.id === "green";
      const level = l.from.id === "alandur" ? ` on the ${l.from.line.id === "green" ? "upper" : "lower"} level` : "";
      if (!i) return `<li style="--c:${l.from.line.colour}"><b class="do">Start at ${h(l.from.name)}</b>${go ? `Go to <b>Platform ${go}</b>${level}. ` : any ? "Check the display for Platform 1, 2, 3 or 4. " : ""}Board the ${train(l)}.<span>${ride(l)}${go || any ? "" : ". Follow the signs to the platform"}</span></li>`;
      const last = legs[i - 1];
      const off = platformOf(last.to, way(last));
      const walk = go ? `Go to <b>Platform ${go}</b>${level}.` : any ? "Go to the Green Line and check the display for Platform 1, 2, 3 or 4." : `Follow the signs to the ${l.from.line.name}.`;
      return `<li class="change" style="--c:${last.from.line.colour};--c2:${l.from.line.colour}"><b class="do">Change at ${h(l.from.name)}</b>Get off${off ? ` on <b>Platform ${off}</b>` : ""}. ${walk} Board the ${train(l)}${terminus(l.from, way(l)) === l.to ? "" : ` to reach <b>${h(l.to.name)}</b>`}.<span>${ride(l)}</span></li>`;
    });
    return [...out, `<li style="--c:${end.line.colour}"><b class="do">Get off at ${h(end.name)}</b></li>`];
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
    toggle("#rain", this.act.rain);
    toggle("#traffic", this.act.traffic);
    toggle("#names", this.act.labels);
    const q = $<HTMLSelectElement>("#quality");
    q.value = quality;
    q.onchange = () => this.act.quality(q.value as Quality);
    document.querySelectorAll<HTMLElement>("button[data-tab]").forEach((b) => (b.onclick = () => {
      if (document.body.dataset.tab === b.dataset.tab) this.openTab("none");
      else if (b.dataset.tab === "ticket") this.openTicket({});
      else this.openTab(b.dataset.tab!);
    }));
  }

  /** On phones one sheet shows at a time; wider screens have room for the panels side by side. */
  private get sheets(): boolean {
    return $("#tabs").offsetHeight > 0;
  }

  private openTab(tab: string) {
    document.body.dataset.tab = tab;
    this.sinceText = 1; // draw the map at once
    document.querySelectorAll<HTMLElement>("button[data-tab]").forEach((b) => b.setAttribute("aria-expanded", String(b.dataset.tab === tab)));
    // Closing a sheet brings back the card it covered.
    if (this.sheets) this.card.hidden = tab !== "none" || !this.picked;
  }

  /** Show a train or station, or close the card. */
  show(p: Picked): void {
    this.picked = p;
    if (p && this.sheets) this.openTab("none");
    this.card.hidden = !p;
    this.card.scrollTop = 0;
    const here = p && "station" in p ? this.net.byId.get(p.station)! : [];
    this.goInside(here.some((s) => s.underground && s.stop) ? here : null);
    if (p) this.fillCard();
  }

  /** Set while a station covers the city, so the city needn't be drawn. */
  get inside(): "flat" | "hall" | null {
    return this.below && (this.flat ? "flat" : "hall");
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
    $("#flat").textContent = this.flat ? "3D view" : "2D view";
    if (here) {
      const [s] = this.stops();
      this.standAt(s, terminus(s, 1) === s ? -1 : 1);
    }
    this.drawn = "";
    this.sinceText = 1;
  }

  /** The part of the screen the panels leave free, or null while a sheet covers the card. */
  private room(): Room | null {
    const [top, card] = [$("#top").getBoundingClientRect(), this.card.getBoundingClientRect()];
    if (!this.sheets) return { x: top.right, y: 8, w: (card.width ? card.left : $("#map").getBoundingClientRect().left) - top.right, h: innerHeight - $("#credits").offsetHeight - 12 };
    if (!card.width) return null;
    const beside = card.left > innerWidth / 3;
    return { x: 0, y: top.bottom + 4, w: beside ? card.left : innerWidth, h: (beside ? $("#credits").getBoundingClientRect().top : card.top) - top.bottom - 8 };
  }

  private drawInside() {
    if (!this.below) return;
    const room = this.room();
    const key = room && JSON.stringify([this.below[0].id, room, innerWidth, innerHeight]);
    if (room && key && key !== this.drawn) {
      this.drawn = key;
      const acts = $("#inside-acts");
      const list = $("#platforms");
      acts.style.cssText = `top:${room.y + 4}px;right:${innerWidth - room.x - room.w + 8}px`;
      list.style.cssText = `left:${room.x + 8}px;width:${room.w - 16}px;bottom:${innerHeight - room.y - room.h + 8}px`;
      if (this.flat) this.cut.draw(this.below, room, short, h);
      else {
        const top = acts.offsetHeight + 8;
        this.act.room({ ...room, y: room.y + top, h: Math.max(60, room.h - top - list.offsetHeight - 16) });
      }
    }
    const hour = this.clock.time / 3600;
    $("#inside").classList.toggle("night", hour < 6 || hour > 18.4);
    if (this.flat) return this.cut.boards((s, to) => this.nextTimes(s, to, innerWidth < 360 ? 1 : innerWidth < 500 ? 2 : 3) || "No trains now");
    const rows = this.stops().flatMap((s) => ([1, -1] as const).map((dir) => ({ s, dir, to: this.towards(s, dir) })));
    const html = rows.map(({ s, dir, to }) => {
      const on = this.spot!.s === s && this.spot!.dir === dir;
      return `<button type="button" data-line="${s.line.id}" data-dir="${dir}" aria-pressed="${on}" style="--c:${s.line.colour}"><b>${h(to)}</b><span>${this.doing(s, dir)}</span></button>`;
    }).join("");
    const box = $("#platforms");
    if (box.dataset.html !== html) {
      const held = document.activeElement?.parentElement === box ? [...box.children].indexOf(document.activeElement!) : -1;
      box.dataset.html = html;
      // Changing the words only, so a tap in progress still counts.
      if (box.children.length !== rows.length) box.innerHTML = html;
      else {
        const next = document.createElement("div");
        next.innerHTML = html;
        [...box.children].forEach((b, i) => {
          const n = next.children[i] as HTMLElement;
          for (const a of n.attributes) b.setAttribute(a.name, a.value);
          [...b.children].forEach((c, k) => c.textContent !== n.children[k].textContent && (c.textContent = n.children[k].textContent));
        });
      }
      if (held >= 0) (box.children[held] as HTMLElement).focus();
    }
    const tall = `${box.offsetHeight}`;
    if (box.dataset.tall !== tall) {
      box.dataset.tall = tall;
      this.drawn = "";
      this.sinceText = 1;
    }
    const { s } = this.spot!;
    this.act.boards(([1, -1] as const).map((dir) => {
      const times = terminus(s, dir) === s ? "" : this.nextTimes(s, terminus(s, dir));
      return { to: terminus(s, dir) === s ? "Trains end here" : `To ${short(terminus(s, dir).name)}`, platform: platformOf(s, dir), times: times ? `Next: ${times}` : "" };
    }));
  }

  private towards(s: Station, dir: 1 | -1): string {
    if (terminus(s, dir) === s) return "Trains end here";
    const n = platformOf(s, dir);
    // Phones have no room for the number; the board in the hall shows it.
    return `${n && innerWidth > 480 ? `Platform ${n} to` : "To"} ${short(terminus(s, dir).name)}`;
  }

  /** What is happening at a platform now, in a few words. */
  private doing(s: Station, dir: 1 | -1): string {
    const t = this.tables.find((x) => x.line === s.line)!.trains.filter((x) => x.running && x.dir === dir && Math.abs(x.d - s.d) < 700).sort((a, b) => Math.abs(a.d - s.d) - Math.abs(b.d - s.d))[0];
    const past = t ? (t.d - s.d) * dir : 0;
    if (t && Math.abs(past) < 1 && t.phase !== "moving") return t.door > 0.9 ? "Doors open" : "Train waiting";
    if (t && past < 0 && t.next === s && t.nextIn < 40) return "Train arriving";
    if (t && past > 0 && past < 160 && t.phase === "moving") return "Train leaving";
    if (terminus(s, dir) === s) return "Waiting for a train";
    const next = this.nextTimes(s, terminus(s, dir), 1);
    return next ? (next === "now" ? "Train due now" : `Next train in ${next}`) : "No trains now";
  }

  /** Such as "now, 6, 12 min", or nothing when no train is due. */
  private nextTimes(s: Station, to: Station, count = 3): string {
    const next = this.tables.find((t) => t.line === s.line)!.arrivals(s, this.clock.time).filter((a) => a.to === to && a.in < 7200);
    const times = next.slice(0, count).map((a) => (a.in < 45 ? "now" : String(Math.round(a.in / 60))));
    return times.length ? `${times.join(", ")}${times[times.length - 1] === "now" ? "" : " min"}` : "";
  }

  private fillCard() {
    const p = this.picked;
    if (!p) return;
    if ("train" in p) {
      if (!p.train.running) return this.act.select(null);
      this.paint(this.trainCard(p.train));
    } else this.paint(this.stationCard(p.station));
  }

  /** Rewrite only when something changed, so a button isn't replaced mid-tap. */
  private paint(html: string) {
    if (this.card.dataset.html === html) return;
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.act;
    this.card.dataset.html = html;
    this.card.innerHTML = html;
    if (focused) this.card.querySelector<HTMLElement>(`[data-act="${focused}"]`)?.focus();
  }

  private trainCard(t: TrainState): string {
    const { line } = t;
    const span = Math.abs(t.to.d - t.from.d);
    const done = Math.max(0, Math.min(1, Math.abs(t.d - t.from.d) / span));
    const ahead = (s: Station) => (s.d - t.d) * t.dir > -50;
    const joins = line.stations.filter((s) => s.stop && ahead(s) && s !== t.last && this.net.byId.get(s.id)!.length > 1);
    const status = t.phase === "turning" ? "Turning round for its next trip" : t.phase === "stopped" ? `Stopped at ${h(t.last.name)}` : `Moving, ${Math.round(Math.abs(t.v) * 3.6)} km/h`;
    const watching = this.act.watching() === t;
    return `<header><div><p class="kind"><i class="dot" style="--c:${line.colour}"></i>${line.name} train ${t.id.split(" ")[1]}</p>
      <h2>${h(short(t.from.name))} to ${h(short(t.to.name))}</h2></div><button type="button" class="close" data-act="close" aria-label="Close">✕</button></header>
      <p>${status}</p>
      <div class="route" style="--c:${line.colour}"><i style="transform:scaleX(${done.toFixed(2)})"></i></div>
      <dl><dt>Next stop<b>${h(t.next.name)}</b></dt><dd>${minutes(t.nextIn)}</dd>
      ${t.next === t.to ? "" : `<dt>Last stop<b>${h(t.to.name)}</b></dt><dd>${minutes(t.endIn)}</dd>`}
      ${joins.map((s) => `<dt>Change for the ${this.net.byId.get(s.id)!.filter((o) => o.line !== line).map((o) => o.line.name).join(", ")}<b>${h(s.name)}</b></dt><dd>${minutes(this.reach(t, s))}</dd>`).join("")}</dl>
      <div class="acts"><button type="button" class="primary" data-act="${watching ? "release" : "follow"}">${watching ? "Stop following" : "Follow train"}</button><button type="button" data-act="cab">Cab view</button><button type="button" data-act="next">Next train</button></div>
      <p class="note">Timetable estimate, not live tracking.</p>`;
  }

  /** Seconds until a train calls at a station ahead of it. */
  private reach(t: TrainState, s: Station): number {
    const calls = this.tables.find((x) => x.line === t.line)!.calls[t.to.d > t.from.d ? 1 : -1];
    return Math.max(0, t.endIn - (calls[calls.length - 1].arrive - calls.find((c) => c.station === s)!.arrive));
  }

  private stationCard(id: string): string {
    const here = this.net.byId.get(id)!;
    const [s] = here;
    const rows = here.flatMap((st) => {
      if (!st.stop) return [];
      return [1, -1].map((dir) => {
        const to = terminus(st, dir);
        const times = to === st ? "" : this.nextTimes(st, to);
        return times && `<dt><i class="dot" style="--c:${st.line.colour}"></i>${st.line.name} to<b>${h(short(to.name))}</b></dt><dd>${times}</dd>`;
      });
    });
    const body = !here.some((x) => x.stop) ? "<p>Not open yet. Trains pass without stopping.</p>" : rows.join("") ? `<p class="kind">Next trains</p><dl>${rows.join("")}</dl>` : "<p>No trains now. Service runs from about 5 AM to 11 PM.</p>";
    return `<header><div><p class="kind">${here.map((x) => `<i class="dot" style="--c:${x.line.colour}"></i>`).join("")}${here.length > 1 ? "Change lines here" : `${s.line.name}, ${s.underground ? "underground" : "elevated"}`}</p>
      <h2>${h(s.name)}</h2>${s.nameTa ? `<p lang="ta">${h(s.nameTa)}</p>` : ""}</div><button type="button" class="close" data-act="close" aria-label="Close">✕</button></header>
      ${this.nearest?.id === id ? `<p class="near">Nearest to you, about ${this.nearest.km < 1 ? `${Math.max(1, Math.round(this.nearest.km * 10)) * 100} m` : `${this.nearest.km.toFixed(1)} km`} away in a straight line</p>` : ""}
      <div class="more">${body}</div>
      ${here.some((x) => x.stop) ? `<div class="acts"><button type="button" class="primary" data-act="from">Ticket from here</button><button type="button" data-act="to">Ticket to here</button>${!this.below && here.some((x) => x.underground && x.stop) ? `<button type="button" data-act="inside">See inside</button>` : ""}</div>` : ""}
      <p class="note more">Timetable estimate, not live tracking.</p>`;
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
      const r = this.mini.getBoundingClientRect();
      const [px, py] = [e.clientX - r.left, e.clientY - r.top];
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
    c.lineJoin = c.lineCap = "round";
    for (const l of this.net.lines) {
      c.strokeStyle = l.colour;
      c.lineWidth = 3;
      c.beginPath();
      const end = l.stations[l.stations.length - 1].d;
      for (let d = l.stations[0].d; d <= end; d += 150) {
        const p = l.alignment.point(d);
        c.lineTo(...at(p.x, p.z));
      }
      c.stroke();
    }
    for (const l of this.net.lines)
      for (const s of l.stations) {
        c.fillStyle = s.stop ? "#eef2f6" : "#5d6773";
        c.beginPath();
        c.arc(...at(s.x, s.z), this.net.byId.get(s.id)!.length > 1 ? 4 : 1.9, 0, 7);
        c.fill();
      }
    const picked = this.picked && "train" in this.picked ? this.picked.train : null;
    for (const t of this.tables.flatMap((x) => x.trains)) {
      if (!t.running) continue;
      const p = t.line.alignment.point(t.d);
      c.fillStyle = t.line.colour;
      c.strokeStyle = t === picked ? "#ffffff" : "#0c1118";
      c.lineWidth = t === picked ? 2.5 : 1.5;
      c.beginPath();
      c.arc(...at(p.x, p.z), t === picked ? 6 : 4.2, 0, 7);
      c.fill();
      c.stroke();
    }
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
    const sheet = this.card.hidden ? ["#ticket", "#map"].map((id) => $(id)).find((e) => e.offsetHeight) : this.card;
    if (!sheet) return 0;
    const middle = ($("#top").getBoundingClientRect().bottom + sheet.getBoundingClientRect().top) / 2;
    return Math.max(0, innerHeight / 2 - middle);
  }

  update(dt: number): void {
    if (this.inside === "flat") this.cut.move(this.tables);
    this.sinceText += dt;
    if (this.sinceText < 0.25) return;
    this.sinceText = 0;
    this.act.lift(this.lift());
    const s = this.clock.time;
    const hour = Math.floor(s / 3600);
    $("#clock time").textContent = `${hour % 12 || 12}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
    $("#mode").textContent = this.clock.live ? "Now" : this.clock.paused ? "Paused" : this.clock.speed === 1 ? "" : `${this.clock.speed}x`;
    const c = this.clock;
    press("#live", () => c.live);
    press("#pause", () => c.paused);
    press("[data-speed]", (b) => !c.live && !c.paused && Number(b.dataset.speed) === c.speed);
    const counts = this.tables.map((t) => t.trains.filter((x) => x.running).length);
    const total = counts.reduce((a, b) => a + b, 0);
    $("#total").textContent = String(total);
    const list = this.net.lines.map((l, i) => `<li><i class="dot" style="--c:${l.colour}"></i>${l.name.split(" ")[0]} ${counts[i]}</li>`).join("");
    if ($("#per-line").dataset.html !== list) $("#per-line").innerHTML = $("#per-line").dataset.html = list;
    $("#closed").hidden = total > 0 || (s >= SERVICE_START && s <= SERVICE_END);
    if (!this.card.hidden) this.fillCard();
    this.drawInside();
    this.drawMap();
  }
}
