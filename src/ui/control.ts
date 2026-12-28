import { SimClock } from "../sim/clock.ts";
import { LATE, outlook, play, spots, type Disruption, type Played, type Spot } from "../sim/disrupt.ts";
import type { Network, Station } from "../sim/network.ts";
import { SERVICE_END, SERVICE_START, type LineTimetable } from "../sim/timetable.ts";
import { current, nameOf, tr } from "./lang.ts";
import { spot } from "./page.ts";

const AMBER = "#ffb020";
const RED = "#ff5a4d";
/** Later than this is drawn in red (s). */
const VERY_LATE = 300;
/** Height of one line's strip, and where its track runs (px). */
const ROW = 104;
const TRACK = 60;
const EDGE = 16;

const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const mins = (s: number) => tr("{n} min", { n: Math.max(1, Math.round(s / 60)) });

/**
 * A practice copy of the day's timetable where trains can be delayed and stations closed.
 * It has its own clock and its own trains, so nothing here reaches the passenger map, fares or times.
 */
export class ControlRoom {
  private readonly box = document.createElement("dialog");
  private readonly net: Network;
  private readonly tables: LineTimetable[];
  private readonly clock = new SimClock();
  private wrong: Disruption = { holds: [], closures: [] };
  private days: Played[] = [];
  private now: Spot[] = [];
  private picked = "";
  private last = 0;
  private since = 1;
  private readonly at: (s: number) => string;

  constructor(net: Network, tables: LineTimetable[], clockAt: (s: number) => string) {
    this.net = net;
    this.tables = tables;
    this.at = clockAt;
    this.box.id = "control";
    this.box.setAttribute("aria-labelledby", "control-h");
    document.body.append(this.box);
    this.box.addEventListener("click", (e) => this.press((e.target as HTMLElement).closest<HTMLElement>("[data-do]")));
  }

  get open(): boolean {
    return this.box.open;
  }

  show(time: number): void {
    this.reset(time);
    this.build();
    this.box.showModal();
    this.last = performance.now();
    requestAnimationFrame(this.tick);
  }

  /** Start again from an ordinary day. At night there is nothing to disturb, so start in the morning. */
  private reset(time: number): void {
    this.wrong = { holds: [], closures: [] };
    this.picked = "";
    this.clock.setTime(time > SERVICE_START + 1800 && time < SERVICE_END - 3600 ? time : 9 * 3600);
    this.clock.setSpeed(10);
    this.replay();
  }

  private replay(): void {
    this.days = this.tables.map((t) => play(t, this.wrong));
    this.since = 1;
  }

  private $<T extends HTMLElement>(sel: string): T {
    return this.box.querySelector<T>(sel)!;
  }

  private build(): void {
    const button = (what: string, label: string, more = "") => `<button type="button" data-do="${what}" ${more}>${label}</button>`;
    this.box.innerHTML = `<header><h2 id="control-h">${tr("Control room")}</h2><b class="badge">${tr("Simulation")}</b>${button("close", "✕", `class="close" aria-label="${tr("Close")}"`)}</header>
      <p>${tr("Delay a train or close a station and see what happens. This is practice: nothing here changes the passenger map or its times.")}</p>
      <div class="bar"><time></time>${button("pause", tr("Pause"))}${[1, 10, 60].map((n) => button("speed", `${n}x`, `data-n="${n}"`)).join("")}${button("reset", tr("Start again"))}</div>
      <canvas role="img" aria-label="${tr("The three lines with their trains. Tap a train or a station to choose it.")}"></canvas>
      <p class="key"><i style="--c:#eef2f6"></i>${tr("On time")} <i style="--c:${AMBER}"></i>${tr("Late")} <i style="--c:${RED}"></i>${tr("More than 5 min late")} <i class="shut">✕</i>${tr("Closed station")}</p>
      <div class="desk">
        <section><label>${tr("Delay a train")} <select id="control-train"></select></label><div class="row">${[5, 10, 20].map((n) => button("hold", tr("+{n} min", { n }), `data-n="${n}"`)).join("")}</div></section>
        <section><label>${tr("Close a station")} <select id="control-station">${this.net.lines.map((l) => `<optgroup label="${tr(l.name)}">${l.stations.filter((s) => s.stop && this.closable(s)).map((s) => `<option value="${s.id}">${h(nameOf(s))}</option>`).join("")}</optgroup>`).join("")}</select></label><div class="row">${button("shut", "")}</div></section>
        <section id="control-said" role="status"></section>
      </div>
      <p class="note">${tr("Worked out from the timetable: trains keep their order, stay 90 seconds apart, and catch up with 20 second stops and quicker turns. Real controllers can also cancel or add trains.")}</p>`;
    this.$("#control-station").onchange = () => (this.since = 1);
    this.$("#control-train").onchange = (e) => {
      this.picked = (e.target as HTMLSelectElement).value;
      this.since = 1;
    };
    this.$("canvas").onclick = (e) => this.tap(e);
  }

  /** Every train has to turn round at the ends of its line. */
  private closable(s: Station): boolean {
    return !this.net.byId.get(s.id)!.some((o) => this.tables.some((t) => t.line === o.line && [t.calls[1][0], t.calls[-1][0]].some((c) => c.station === o)));
  }

  private shut(id: string): boolean {
    return this.wrong.closures.some((c) => c.station === id && this.clock.time >= c.from && this.clock.time < c.to);
  }

  private press(b: HTMLElement | null): void {
    if (!b) return;
    const n = Number(b.dataset.n);
    const time = this.clock.time;
    switch (b.dataset.do) {
      case "close": return this.box.close();
      case "pause": this.clock.setPaused(!this.clock.paused); break;
      case "speed": this.clock.setSpeed(n); break;
      case "reset": this.reset(time); break;
      case "hold": {
        const train = this.$<HTMLSelectElement>("#control-train").value;
        if (!train) return;
        this.picked = train;
        this.wrong.holds.push({ train, at: time, seconds: n * 60 });
        this.replay();
        break;
      }
      case "shut": {
        const station = this.$<HTMLSelectElement>("#control-station").value;
        const open = this.wrong.closures.find((c) => c.station === station && c.to === Infinity);
        if (open) open.to = time;
        else this.wrong.closures.push({ station, from: time, to: Infinity });
        this.replay();
        break;
      }
    }
    this.since = 1;
  }

  private place(s: { d: number }, stations: Station[], w: number): number {
    const [a, b] = [stations[0].d, stations[stations.length - 1].d];
    return EDGE + ((s.d - a) / (b - a)) * (w - 2 * EDGE);
  }

  private tap(e: MouseEvent): void {
    const r = this.$("canvas").getBoundingClientRect();
    const [x, y] = [spot(e).x - r.left, spot(e).y - r.top];
    const row = Math.min(this.net.lines.length - 1, Math.max(0, Math.floor(y / ROW)));
    const line = this.net.lines[row];
    const from = y - row * ROW - TRACK;
    let near = 24;
    let hit = () => {};
    const look = (d: number, dy: number, then: () => void) => {
      const far = Math.hypot(this.place({ d }, line.stations, r.width) - x, from - dy);
      if (far < near) [near, hit] = [far, then];
    };
    for (const t of this.now) if (t.line === line) look(t.d, -t.dir * 15, () => (this.picked = this.$<HTMLSelectElement>("#control-train").value = t.id));
    for (const s of line.stations) if (s.stop && this.closable(s)) look(s.d, 0, () => (this.$<HTMLSelectElement>("#control-station").value = s.id));
    hit();
    this.since = 1;
  }

  private readonly tick = (now: number): void => {
    if (!this.box.open) return;
    requestAnimationFrame(this.tick);
    const dt = Math.max(0, now - this.last) / 1000;
    this.last = now;
    this.clock.tick(dt);
    this.since += dt;
    // Ten pictures a second is enough here, and kind to an old phone.
    if (this.since < 0.1) return;
    this.since = 0;
    this.now = this.days.flatMap((d) => spots(d, this.clock.time));
    this.fill();
    this.draw();
  };

  private fill(): void {
    const { clock } = this;
    this.$("time").textContent = this.at(clock.time);
    for (const b of this.box.querySelectorAll<HTMLElement>("[data-do]")) {
      const on = b.dataset.do === "pause" ? clock.paused : b.dataset.do === "speed" ? !clock.paused && clock.speed === Number(b.dataset.n) : null;
      if (on !== null) b.setAttribute("aria-pressed", String(on));
    }
    const list = this.$<HTMLSelectElement>("#control-train");
    const options = this.net.lines.map((l) => `<optgroup label="${tr(l.name)}">${this.now.filter((t) => t.line === l).map((t) => `<option value="${t.id}">${h(this.called(t))}: ${tr("{a} to {b}", { a: h(nameOf(t.to.line.stations.find((s) => s.stop && s !== t.to && (t.dir > 0 ? s.index < t.to.index : s.index > t.to.index))!)), b: h(nameOf(t.to)) })}</option>`).join("")}</optgroup>`).join("");
    // An open list must not change under a finger.
    if (list.dataset.html !== options && document.activeElement !== list) {
      list.innerHTML = list.dataset.html = options;
      if (this.now.some((t) => t.id === this.picked)) list.value = this.picked;
    }
    for (const b of this.box.querySelectorAll<HTMLButtonElement>('[data-do="hold"]')) b.disabled = !this.now.length;
    this.picked ||= list.value;
    const station = this.$<HTMLSelectElement>("#control-station").value;
    this.$('[data-do="shut"]').textContent = this.shut(station) ? tr("Open it again") : tr("Close it");
    const said = this.said();
    const box = this.$("#control-said");
    if (box.dataset.html !== said) box.innerHTML = box.dataset.html = said;
  }

  private called(t: { id: string; line: { name: string } }): string {
    return tr("{line} train {n}", { line: tr(t.line.name), n: t.id.split(" ")[1] });
  }

  /** What the disruption is doing, and what is still to come. */
  private said(): string {
    const time = this.clock.time;
    const out: string[] = [];
    if (!this.now.length) return `<p>${tr("No trains are running at this hour. Press Start again.")}</p>`;
    const { trains, clear } = outlook(this.days, time);
    const late = this.now.filter((t) => t.late >= LATE).sort((a, b) => b.late - a.late);
    if (trains.length) {
      out.push(`<h3>${tr(late.length === 1 ? "1 train is late now" : "{n} trains are late now", { n: late.length })}</h3>`);
      out.push(`<p>${tr(trains.length === 1 ? "The delay reaches 1 train from here on. Everything is on time again by about {t}." : "The delay reaches {n} trains from here on. Everything is on time again by about {t}.", { n: trains.length, t: `<b>${this.at(clear)}</b>` })}</p>`);
      out.push(`<ul>${late.slice(0, 6).map((t) => `<li style="--c:${t.line.colour}"><i class="dot"></i>${h(this.called(t))} <span>${h(nameOf(t.at ?? t.next))}</span> <b style="color:${t.late > VERY_LATE ? RED : AMBER}">+${mins(t.late)}</b></li>`).join("")}</ul>`);
    }
    for (const { station } of this.wrong.closures.filter((c) => this.shut(c.station))) {
      const here = this.net.byId.get(station)!.filter((s) => s.stop);
      const missed = here.flatMap((s) => ([1, -1] as const).flatMap((dir) => this.tables.find((t) => t.line === s.line)!.runs(s, dir, time, 60))).filter((r) => r.arrive < time + 3600).length;
      const beside = [...new Set(here.flatMap((s) => [-1, 1].map((way) => {
        for (let o = s.line.stations[s.index + way]; o; o = s.line.stations[o.index + way]) if (o.stop && !this.shut(o.id)) return nameOf(o);
        return "";
      })).filter(Boolean))];
      out.push(`<h3>${tr("{s} is closed", { s: h(nameOf(here[0])) })}</h3><p>${tr("Trains pass without stopping, about {n} in the next hour. Nearest open stations: {list}.", { n: missed, list: h(beside.join(", ")) })}${here.length > 1 ? ` ${tr("Nobody can change lines here.")}` : ""}</p>`);
    }
    return out.join("") || `<p>${tr("All trains are on time.")}</p>`;
  }

  private draw(): void {
    const canvas = this.$<HTMLCanvasElement>("canvas");
    const w = canvas.clientWidth;
    const tall = ROW * this.net.lines.length;
    const dpr = Math.min(2, devicePixelRatio);
    if (canvas.width !== Math.round(w * dpr)) [canvas.width, canvas.height, canvas.style.height] = [Math.round(w * dpr), Math.round(tall * dpr), `${tall}px`];
    const c = canvas.getContext("2d")!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, w, tall);
    const font = (px: number) => (c.font = `600 ${px}px system-ui, "Noto Sans Tamil", sans-serif`);
    const chosen = this.$<HTMLSelectElement>("#control-station").value;
    this.net.lines.forEach((l, row) => {
      const y = row * ROW + TRACK;
      const px = (d: number) => this.place({ d }, l.stations, w);
      c.textBaseline = "middle";
      c.textAlign = "left";
      c.fillStyle = "#eef2f6";
      font(13);
      c.fillText(tr(l.name), EDGE - 4, y - 46);
      c.strokeStyle = l.colour;
      c.lineWidth = 5;
      c.lineCap = "round";
      c.beginPath();
      c.moveTo(px(l.stations[0].d), y);
      c.lineTo(px(l.stations[l.stations.length - 1].d), y);
      c.stroke();
      // Names at the ends, and of whatever is chosen or closed, where they fit.
      font(current() === "ta" ? 11 : 12);
      const taken: [number, number][] = [];
      const name = (s: Station, colour: string) => {
        const wide = c.measureText(nameOf(s)).width;
        const x = Math.min(w - wide - 4, Math.max(4, px(s.d) - wide / 2));
        if (taken.some(([a, b]) => x < b + 8 && x + wide > a - 8)) return;
        taken.push([x, x + wide]);
        c.fillStyle = colour;
        c.fillText(nameOf(s), x, y + 34);
      };
      const open = l.stations.filter((s) => s.stop);
      for (const s of open) if (this.shut(s.id)) name(s, RED);
      for (const s of open) if (s.id === chosen) name(s, "#ffffff");
      for (const s of [open[0], open[open.length - 1], ...open.filter((o) => this.net.byId.get(o.id)!.length > 1), ...open]) if (s.id !== chosen && !this.shut(s.id)) name(s, "#a9b4c0");
      for (const s of open) {
        const x = px(s.d);
        if (this.shut(s.id)) {
          c.strokeStyle = RED;
          c.lineWidth = 3;
          c.beginPath();
          for (const k of [-1, 1]) {
            c.moveTo(x - 5, y - 5 * k);
            c.lineTo(x + 5, y + 5 * k);
          }
          c.stroke();
          continue;
        }
        c.fillStyle = "#121924";
        c.strokeStyle = s.id === chosen ? "#ffffff" : "#c8d0d9";
        c.lineWidth = s.id === chosen ? 3 : 1.5;
        c.beginPath();
        c.arc(x, y, s.id === chosen ? 5 : 3, 0, 7);
        c.fill();
        c.stroke();
      }
      // Trains run above the track one way and below it the other, pointing where they go.
      const marked: [number, number][] = [];
      for (const t of [...this.now].sort((a, b) => b.late - a.late)) {
        if (t.line !== l) continue;
        const [x, ty] = [px(t.d), y - t.dir * 15];
        c.fillStyle = t.late < LATE ? "#eef2f6" : t.late > VERY_LATE ? RED : AMBER;
        c.beginPath();
        c.moveTo(x + 7 * t.dir, ty);
        c.lineTo(x - 5 * t.dir, ty - 5);
        c.lineTo(x - 5 * t.dir, ty + 5);
        c.closePath();
        c.fill();
        if (t.id === this.picked) {
          c.strokeStyle = "#ffffff";
          c.lineWidth = 2;
          c.beginPath();
          c.arc(x, ty, 10, 0, 7);
          c.stroke();
        }
        // On a narrow screen only the latest of a bunch has room for its minutes.
        if (t.late >= LATE && !marked.some(([a, way]) => way === t.dir && Math.abs(a - x) < 24)) {
          marked.push([x, t.dir]);
          font(11);
          c.textAlign = "center";
          c.fillText(`+${Math.round(t.late / 60)}`, x, ty - 14 * t.dir);
          c.textAlign = "left";
        }
      }
    });
  }
}
