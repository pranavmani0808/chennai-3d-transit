import type { Network, Station } from "../sim/network.ts";
import type { SimClock } from "../sim/clock.ts";
import { toXZ } from "../sim/geo.ts";
import { planTrip } from "../sim/fares.ts";
import { SERVICE_END, SERVICE_START, type LineTimetable, type TrainState } from "../sim/timetable.ts";
import { moveTrains, platformsHtml } from "./platforms.ts";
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
    from.innerHTML = to.innerHTML = options;
    from.value = "vadapalani";
    to.value = "alandur";
    const show = () => this.showFare(from.value, to.value);
    from.onchange = to.onchange = show;
    $("#swap").onclick = () => {
      [from.value, to.value] = [to.value, from.value];
      show();
    };
    $("#trip").onsubmit = (e) => e.preventDefault();
    show();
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
      const from = $<HTMLSelectElement>("#from");
      from.value = id;
      from.dispatchEvent(new Event("change"));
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
    const box = $("#fare");
    const trip = planTrip(this.net, from, to);
    if (!trip) {
      box.innerHTML = `<p class="note">Choose two different stations.</p>`;
      return;
    }
    const steps = trip.legs.map((leg, i) => {
      const line = leg.from.line;
      const open = line.stations.filter((s) => s.stop);
      const towards = leg.to.index > leg.from.index ? open[open.length - 1] : open[0];
      const go = i ? `Change at ${h(leg.from.name)} to the ${line.name}` : `Take the ${line.name} from ${h(leg.from.name)}`;
      return `<li style="--c:${line.colour}"><b>${go}</b><br>Board a train going to <b>${h(short(towards.name))}</b><br><span>${leg.stops} stop${leg.stops > 1 ? "s" : ""}, get off at ${h(leg.to.name)}</span></li>`;
    });
    const level = trip.legs.some((l, i) => i > 0 && l.from.id === "alandur") ? " At Alandur, Blue Line trains use the lower level and Green Line trains the upper one." : "";
    box.innerHTML = `<p class="price"><strong>₹${trip.fare}</strong><span>${trip.km.toFixed(1)} km, about ${trip.minutes} min</span></p>
      <ol class="steps">${steps.join("")}</ol>
      <p class="note">${trip.legs.length > 1 ? `Check the platform number on the station signs.${level}` : "Check the platform number on the station signs."} Full fare by distance band; mobile QR tickets are reported to cost 20% less.</p>`;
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
    document.querySelectorAll<HTMLElement>("#tabs button").forEach((b) => (b.onclick = () => this.openTab(document.body.dataset.tab === b.dataset.tab ? "none" : b.dataset.tab!)));
  }

  private openTab(tab: string) {
    document.body.dataset.tab = tab;
    this.sinceText = 1; // draw the map at once
    document.querySelectorAll<HTMLElement>("#tabs button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.tab === tab)));
    if (tab !== "none") this.card.hidden = true;
  }

  /** Show a train or station, or close the card. */
  show(p: Picked): void {
    this.picked = p;
    this.openTab("none");
    this.card.hidden = !p;
    this.card.scrollTop = 0;
    this.card.classList.toggle("wide", !!p && "station" in p && this.net.byId.get(p.station)![0].underground);
    if (p) this.fillCard();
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
    this.moveTrains();
    if (focused) this.card.querySelector<HTMLElement>(`[data-act="${focused}"]`)?.focus();
  }

  private moveTrains() {
    const p = this.picked;
    if (p && "station" in p && !this.card.hidden) moveTrains(this.card, this.net.byId.get(p.station)!, this.tables);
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
      const next = this.tables.find((t) => t.line === st.line)!.arrivals(st, this.clock.time);
      const ends = [...new Set(next.map((a) => a.to))];
      return ends.map((to) => {
        const times = next.filter((a) => a.to === to && a.in < 7200).slice(0, 3).map((a) => (a.in < 45 ? "now" : String(Math.round(a.in / 60))));
        return times.length ? `<dt><i class="dot" style="--c:${st.line.colour}"></i>${st.line.name} to<b>${h(short(to.name))}</b></dt><dd>${times.join(", ")}${times[times.length - 1] === "now" ? "" : " min"}</dd>` : "";
      });
    });
    const plan = here.filter((x) => x.underground && x.stop).map((x) => platformsHtml(x, short, h)).join("");
    const body = !here.some((x) => x.stop) ? "<p>Not open yet. Trains pass without stopping.</p>" : rows.join("") ? `<p class="kind">Next trains</p><dl>${rows.join("")}</dl>` : "<p>No trains now. Service runs from about 5 AM to 11 PM.</p>";
    return `<header><div><p class="kind">${here.map((x) => `<i class="dot" style="--c:${x.line.colour}"></i>`).join("")}${here.length > 1 ? "Change lines here" : `${s.line.name}, ${s.underground ? "underground" : "elevated"}`}</p>
      <h2>${h(s.name)}</h2>${s.nameTa ? `<p lang="ta">${h(s.nameTa)}</p>` : ""}</div><button type="button" class="close" data-act="close" aria-label="Close">✕</button></header>
      ${this.nearest?.id === id ? `<p class="near">Nearest to you, about ${this.nearest.km < 1 ? `${Math.max(1, Math.round(this.nearest.km * 10)) * 100} m` : `${this.nearest.km.toFixed(1)} km`} away in a straight line</p>` : ""}
      ${plan}
      ${body}
      ${here.some((x) => x.stop) ? `<div class="acts"><button type="button" class="primary" data-act="from">Ticket from here</button><button type="button" data-act="to">Ticket to here</button></div>` : ""}
      <p class="note">${plan ? "Simple diagram, not the exact layout. Follow the signs at the station. " : ""}Timetable estimate, not live tracking.</p>`;
  }

  private onCard(e: MouseEvent) {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    const p = this.picked;
    if (!act || !p) return;
    if (act === "close") return this.act.select(null);
    if ("station" in p) {
      const sel = $<HTMLSelectElement>(act === "from" ? "#from" : "#to");
      sel.value = p.station;
      sel.dispatchEvent(new Event("change"));
      this.openTab("ticket");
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
        this.act.flyTo((px - ox) / k, (py - oz) / k);
      }
    };
    $("#whole").onclick = () => this.act.wholeCity();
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
    if (!$("#tabs").offsetHeight) return 0;
    const sheet = this.card.hidden ? ["#ticket", "#map", "#view"].map((id) => $(id)).find((e) => e.offsetHeight) : this.card;
    if (!sheet) return 0;
    const middle = ($("#top").getBoundingClientRect().bottom + sheet.getBoundingClientRect().top) / 2;
    return Math.max(0, innerHeight / 2 - middle);
  }

  update(dt: number): void {
    this.moveTrains();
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
    this.drawMap();
  }
}
