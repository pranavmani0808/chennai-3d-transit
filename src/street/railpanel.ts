import type { LocalStop, LocalTrain, LocalTrains } from "../sim/local.ts";
import { onLang, tr } from "../ui/lang.ts";
import { clockAt, morph } from "../ui/ui.ts";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const mins = (s: number) => tr("{n} min", { n: Math.max(1, Math.round(s / 60)) });
const byName = (a: [unknown, string], b: [unknown, string]) => a[1].localeCompare(b[1]);

export interface RailShows {
  now(): number;
  /** Day of the week, 0 for Sunday. */
  day(): number;
  name(s: LocalStop): string;
  /** The stop to start with. */
  start(): number;
  follow(t: LocalTrain): void;
}

/** The local trains' own panel: the next ones from a station, or all that are running. */
export class RailPanel {
  /** The station chosen, or the one last tapped on the map. */
  at: number | null = null;
  private part = "";
  private wait = 0;

  private readonly locals: LocalTrains;
  private readonly on: RailShows;

  constructor(locals: LocalTrains, on: RailShows) {
    [this.locals, this.on] = [locals, on];
    $("#rail-close").onclick = () => $(`#open [data-tab="rail"][data-part="${this.part}"]`).click();
    $("#rail-box").addEventListener("change", (e) => {
      const { id, value } = e.target as HTMLSelectElement;
      if (id === "rail-at") this.at = Number(value);
      this.wait = 0;
    });
    $("#rail-box").addEventListener("click", (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>("[data-local]")?.dataset.local;
      const t = locals.running.find((x) => x.id === id);
      if (!t) return;
      $("#rail-close").click();
      on.follow(t);
    });
    onLang(() => (this.part = ""));
  }

  update(dt: number): void {
    const { tab, part } = document.body.dataset;
    if (tab !== "rail") return void (this.part = "");
    if (part !== this.part) this.build((this.part = part!));
    else if ((this.wait -= dt) > 0) return;
    this.wait = 1;
    const note = `<p class="note">${tr("Timetable estimate, not live tracking.")}</p>`;
    morph($("#rail-list"), (part === "next" ? this.next() : this.track()) + note);
  }

  private build(part: string): void {
    this.at ??= this.on.start();
    $("#rail-h").textContent = tr(part === "next" ? "Next trains" : "Track a train");
    const { stops } = this.locals;
    const options = stops.map((s, i): [number, string] => [i, this.on.name(s)]).sort(byName).map(([i, name]) => `<option value="${i}"${i === this.at ? " selected" : ""}>${h(name)}</option>`).join("");
    const ends = [...new Set(this.locals.running.map((t) => t.stops[t.stops.length - 1]))].map((s): [number, string] => [stops.indexOf(s), this.on.name(s)]).sort(byName).map(([i, name]) => `<option value="${i}">${tr("To {s}", { s: h(name) })}</option>`).join("");
    $("#rail-box").innerHTML = `${part === "next" ? `<label>${tr("From")} <select id="rail-at">${options}</select></label>` : `<label>${tr("Which way?")} <select id="rail-way"><option value="">${tr("All trains")}</option>${ends}</select></label>`}<div id="rail-list" class="live"></div>`;
  }

  private next(): string {
    const now = this.on.now();
    const list = this.locals.leaving(this.at!, now, this.on.day(), 10);
    if (!list.length) return `<p>${tr("No local trains in the next 3 hours.")}</p>`;
    return `<ol class="stops" style="--c:#9a7cf0">${list.map((n) => `<li><span>${tr("{a} to {b}", { a: h(this.on.name(n.from)), b: h(this.on.name(n.to)) })}<small>${clockAt(now + n.wait)}</small></span><b>${n.wait < 45 ? tr("now") : mins(n.wait)}</b></li>`).join("")}</ol>`;
  }

  private track(): string {
    const way = $<HTMLSelectElement>("#rail-way").value;
    const end = (t: LocalTrain) => t.stops[t.stops.length - 1];
    const list = this.locals.running.filter((t) => !way || end(t) === this.locals.stops[Number(way)]).map((t): [LocalTrain, string] => [t, this.on.name(end(t))]).sort(byName);
    if (!list.length) return `<p>${tr("No local trains are running now.")}</p>`;
    return list.map(([t, to]) => {
      const next = this.on.name(t.stops[t.next]);
      return `<button type="button" data-key="${h(t.id)}" data-local="${h(t.id)}"><b>${tr("{a} to {b}", { a: h(this.on.name(t.stops[0])), b: h(to) })}</b><span>${tr("Started at {t}", { t: clockAt(this.on.now() + 86400 - t.since) })}</span><span>${t.nextIn ? `${tr("Next stop {s}", { s: h(next) })}, ${mins(t.nextIn)}` : tr("At {s}", { s: h(next) })}</span></button>`;
    }).join("");
  }
}
