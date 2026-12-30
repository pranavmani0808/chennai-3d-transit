import { Vector3, type PerspectiveCamera } from "three";
import type { Network, Station } from "../sim/network.ts";
import { endsLine, type FutureShow } from "../sim/future.ts";
import type { Env } from "../render/env.ts";
import type { TrainView } from "../render/trains.ts";
import { nameOf, onLang, tr } from "./lang.ts";
import { RAIL_COLOUR, type LocalStation } from "./lines.ts";
import { boxOf } from "./page.ts";

/** Station names over the 3D view, plus where the chosen train is going. */
export class Labels {
  enabled = true;
  private readonly items: { el: HTMLElement; s: Station; at: Vector3; major: boolean; w: number; opens: number }[] = [];
  /** Names along the local train tracks, which can't be tapped. */
  private readonly locals: { el: HTMLElement; s: LocalStation; at: Vector3; w: number }[] = [];
  localOn = true;
  private readonly tag = document.createElement("div");
  private readonly p = new Vector3();
  private readonly panels = document.querySelectorAll<HTMLElement>(".glass, #open button");
  private covered: [number, number, number, number][] = [];
  private age = 99;

  private readonly root = document.querySelector("#labels")!;
  /** The date on the Phase 2 slider, or null when those lines are hidden. */
  private at: number | null = null;

  constructor(net: Network) {
    this.add(net, () => 0);
    this.tag.className = "train";
    this.tag.hidden = true;
    this.root.append(this.tag);
    onLang(() => {
      for (const i of [...this.items, ...this.locals]) {
        i.el.textContent = nameOf(i.s);
        const hidden = i.el.hidden;
        i.el.hidden = false;
        i.w = i.el.offsetWidth;
        i.el.hidden = hidden;
      }
    });
  }

  private add(net: Network, opens: (id: string) => number) {
    const named = new Set(this.items.map((i) => i.s.name));
    for (const list of net.byId.values()) {
      const s = list[0];
      // One name is enough where lines meet.
      if (named.has(s.name)) continue;
      named.add(s.name);
      const el = document.createElement("div");
      el.textContent = nameOf(s);
      el.style.setProperty("--c", s.line.colour);
      this.root.append(el);
      const top = Math.max(...list.map((x) => x.rail));
      this.items.push({ el, s, at: new Vector3(s.x, Math.max(9, top + 13), s.z), major: list.length > 1 || endsLine(s), w: el.offsetWidth, opens: opens(s.id) });
    }
    // Interchanges and termini claim their space first.
    this.items.sort((a, b) => Number(b.major) - Number(a.major) || Number(a.opens > 0) - Number(b.opens > 0));
  }

  addLocal(stations: LocalStation[]): void {
    const named = new Set(this.items.map((i) => i.s.name));
    for (const s of stations) {
      if (named.has(s.name)) continue;
      const el = document.createElement("div");
      el.textContent = nameOf(s);
      el.style.setProperty("--c", RAIL_COLOUR);
      this.root.append(el);
      this.locals.push({ el, s, at: new Vector3(s.x, 9, s.z), w: el.offsetWidth });
    }
  }

  future(show: FutureShow | null): void {
    if (show && !this.items.some((i) => i.opens)) this.add(show.data.net, (id) => show.data.info.get(id)!.opens);
    this.at = show?.at ?? null;
    for (const i of this.items) i.el.classList.toggle("soon", i.opens > (show?.at ?? 0));
  }

  /** The station whose name is at this point of the screen. */
  under(x: number, y: number): string | null {
    const hit = this.items.find(({ el }) => {
      if (el.hidden) return false;
      const r = boxOf(el);
      return x > r.left - 4 && x < r.right + 4 && y > r.top - 6 && y < r.bottom + 6;
    });
    return hit?.s.id ?? null;
  }

  update(env: Env, camera: PerspectiveCamera, w: number, h: number, train: TrainView | null): void {
    // Names never sit under a panel. Measuring is slow, so only now and then.
    if (++this.age > 20) {
      this.age = 0;
      this.covered = [...this.panels].map(boxOf).filter((r) => r.width).map((r) => [r.x, r.y, r.width, r.height]);
    }
    const taken = this.covered.slice();
    const place = (el: HTMLElement, at: Vector3, width: number, limit: number) => {
      this.p.copy(at).project(camera);
      let x = Math.round(((this.p.x + 1) / 2) * w - width / 2);
      const y = Math.round(((1 - this.p.y) / 2) * h - 24);
      let show = this.p.z < 1 && x > -width && x < w && y > -20 && y < h && camera.position.distanceTo(at) < limit;
      x = Math.max(4, Math.min(w - width - 4, x));
      show &&= !taken.some(([a, b, c, d]) => y < b + d && b < y + 24 && x < a + c + 6 && a < x + width + 6);
      el.hidden = !show;
      if (!show) return;
      taken.push([x, y, width, 24]);
      el.style.transform = `translate(${x}px, ${y}px)`;
    };
    if (train?.state.running) {
      const text = tr("To {s}", { s: nameOf(train.state.to) });
      if (this.tag.textContent !== text) this.tag.textContent = text;
      this.tag.style.setProperty("--c", train.state.line.colour);
      this.tag.hidden = false;
      place(this.tag, this.p.clone().copy(train.centre).setY(Math.max(train.centre.y, 0) + 9), this.tag.offsetWidth, Infinity);
    } else this.tag.hidden = true;
    const on = this.enabled && !env.underground;
    for (const i of this.items) {
      if (on && (!i.opens || this.at !== null)) place(i.el, i.at, i.w, i.major ? Infinity : 9000);
      else i.el.hidden = true;
    }
    for (const i of this.locals) {
      if (on && this.localOn) place(i.el, i.at, i.w, Infinity);
      else i.el.hidden = true;
    }
  }
}
