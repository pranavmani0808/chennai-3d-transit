import { BUS_TYPES, type BusType } from "../sim/bustype.ts";
import { Driver, type Halt, type Said } from "../sim/driver.ts";
export { haltsOn } from "../sim/driver.ts";
import type { Path, Spot } from "../sim/path.ts";
import { nameOf, tr } from "../ui/lang.ts";

/** Stops in one go. */
const GO = 3;
const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export interface Ahead {
  room: number;
  light: { to: number; red: boolean; key: string } | null;
}

/** Drive a bus: the game's own screen, with its two pedals. */
export class Game {
  readonly look: BusType;
  readonly path: Path;
  private driver!: Driver;
  readonly name: string;
  private readonly halts: Halt[];
  private readonly close: () => void;
  private readonly box = document.createElement("section");
  private from = 0;
  private wait = 0;
  private quiet = 0;
  private over = false;

  constructor(name: string, look: BusType, path: Path, halts: Halt[], close: () => void) {
    [this.name, this.look, this.path, this.halts, this.close] = [name, look, path, halts, close];
    this.box.id = "game";
    this.box.setAttribute("aria-label", tr("Drive a bus"));
    document.body.append(this.box);
    document.body.classList.add("driving");
    addEventListener("keydown", this.key);
    addEventListener("keyup", this.key);
    addEventListener("blur", this.let);
    // A first stop is often inside a terminus, where no road is drawn.
    this.start(halts.length > GO + 1 ? 1 : 0);
  }

  private start(from: number): void {
    this.from = from;
    this.over = false;
    this.driver = new Driver(this.halts.slice(from, from + GO + 1), this.path.length);
    this.box.innerHTML = `<div class="glass" id="game-top"><p><b>${tr("Bus {n}", { n: h(this.name) })}</b> <span>${tr(BUS_TYPES.find((t) => t.id === this.look)!.name)}</span></p><p id="game-next"></p><p id="game-say" role="status">${tr("Hold Go to drive. Stop at each bus stop and at red signals.")}</p><button type="button" class="close" id="game-end" aria-label="${tr("Stop driving")}">✕</button></div>
      <div id="game-pedals"><button type="button" data-pedal="brake">${tr("Brake")}</button><p id="game-speed"></p><button type="button" class="primary" data-pedal="go">${tr("Go")}</button></div>`;
    this.box.querySelector<HTMLElement>("#game-end")!.onclick = this.close;
    this.box.querySelectorAll<HTMLElement>("[data-pedal]").forEach((b) => {
      const pedal = b.dataset.pedal as "go" | "brake";
      const set = (on: boolean) => {
        this.driver[pedal] = on;
        b.classList.toggle("down", on);
      };
      b.onpointerdown = (e) => (b.setPointerCapture(e.pointerId), set(true));
      b.onpointerup = b.onpointercancel = b.onlostpointercapture = () => set(false);
      // A long press is no menu here.
      b.oncontextmenu = (e) => e.preventDefault();
    });
    this.quiet = 5;
    this.wait = 0;
    this.box.querySelector<HTMLElement>('[data-pedal="go"]')!.focus({ preventScroll: true });
  }

  private readonly key = (e: KeyboardEvent) => {
    if (e.key === "Escape" && e.type === "keydown") return this.close();
    const on = document.activeElement as HTMLElement | null;
    const pedal = e.key === "ArrowUp" || e.key === "w" ? "go" : e.key === "ArrowDown" || e.key === "s" ? "brake" : e.key === " " || e.key === "Enter" ? (on?.dataset.pedal as "go" | "brake" | undefined) : undefined;
    if (!pedal || this.over) return;
    e.preventDefault();
    this.driver[pedal] = e.type === "keydown";
    this.box.querySelector(`[data-pedal="${pedal}"]`)!.classList.toggle("down", e.type === "keydown");
  };

  /** Nothing stays pressed when the window is left. */
  private readonly let = () => {
    this.driver.go = this.driver.brake = false;
    this.box.querySelectorAll(".down").forEach((b) => b.classList.remove("down"));
  };

  /** The middle of the bus. It lies between its two axles, so that it turns smoothly. */
  get spot(): Spot {
    const [a, b] = [this.path.spot(this.driver.d - 4, true), this.path.spot(this.driver.d + 4, true)];
    return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, y: 0, yaw: Math.atan2(a.z - b.z, b.x - a.x) };
  }

  /** Are its doors open? */
  get open(): boolean {
    return this.driver.doors > 0;
  }

  get v(): number {
    return this.driver.v;
  }

  step(dt: number, { room, light }: Ahead): void {
    if (this.over) return;
    const said = this.driver.step(dt, room, light);
    if (said) this.say(said);
    if (said === "end") return this.finish();
    // What it says stays while the bus stands.
    if (this.driver.v > 0.5 && (this.quiet -= dt) <= 0 && this.quiet > -dt) this.box.querySelector("#game-say")!.textContent = "";
    if ((this.wait -= dt) > 0) return;
    this.wait = 0.15;
    const { halts, next, left, v } = this.driver;
    const put = (id: string, html: string) => {
      const e = this.box.querySelector<HTMLElement>(id)!;
      if (e.dataset.html !== html) e.innerHTML = e.dataset.html = html;
    };
    put("#game-speed", `<b>${Math.round(v * 3.6)}</b> ${tr("km/h")}`);
    const ahead = light && light.to > -1 && light.to < 90 ? `<i class="lamp${light.red ? " red" : ""}"></i>${light.red ? tr("Red signal in {n} m", { n: Math.max(0, Math.round(light.to / 5) * 5) }) : tr("Green signal")}` : "";
    put("#game-next", `${tr("Next stop {s}", { s: `<b>${h(nameOf(halts[next]))}</b>` })} · ${left > -5 ? tr("{n} m", { n: Math.max(0, Math.round(left / 5) * 5) }) : tr("Stop now")}<span>${ahead}</span>`);
  }

  private say(what: Said): void {
    const { halts, next } = this.driver;
    const last = nameOf(halts[next - 1]);
    const text = { doors: tr("Doors open. People are getting on."), leave: tr("Doors closed. Go on."), missed: tr("You drove past {s}.", { s: last }), red: tr("That signal was red!"), bump: tr("Too close! Brake earlier."), end: "" }[what];
    this.box.querySelector("#game-say")!.textContent = text;
    this.quiet = 4;
  }

  private finish(): void {
    this.over = true;
    this.let();
    const { served, missed, reds, bumps } = this.driver.score;
    const more = this.from + GO + 1 < this.halts.length;
    const clean = !missed && !reds && !bumps;
    this.box.innerHTML = `<div class="glass" id="game-done" role="dialog" aria-label="${tr("Your drive")}"><h2>${clean ? tr("A perfect drive!") : tr("Your drive")}</h2>
      <dl><dt>${tr("Stops served")}</dt><dd>${served} / ${served + missed}</dd><dt>${tr("Red signals passed")}</dt><dd>${reds}</dd><dt>${tr("Bumps")}</dt><dd>${bumps}</dd></dl>
      <p class="note">${tr("The roads, the route and its stops are real. The traffic, people, trees, signal times and the look of the houses are made up.")}</p>
      <div class="acts">${more ? `<button type="button" class="primary" id="game-more">${tr("Drive on")}</button>` : ""}<button type="button" id="game-again">${tr("Drive again")}</button><button type="button" id="game-close">${tr("Finish")}</button></div></div>`;
    const on = (id: string, act: () => void) => { const b = this.box.querySelector<HTMLElement>(id); if (b) b.onclick = act; };
    on("#game-more", () => this.start(this.from + GO));
    on("#game-again", () => this.start(this.from));
    on("#game-close", this.close);
    this.box.querySelector<HTMLElement>("button")!.focus();
  }

  stop(): void {
    removeEventListener("keydown", this.key);
    removeEventListener("keyup", this.key);
    removeEventListener("blur", this.let);
    document.body.classList.remove("driving");
    this.box.remove();
  }
}
