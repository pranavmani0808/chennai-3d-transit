import { Vector3, type PerspectiveCamera } from "three";
import type { Network, Station } from "../sim/network.ts";
import type { Env } from "../render/env.ts";
import type { TrainView } from "../render/trains.ts";

/** Station names over the 3D view, plus where the chosen train is going. */
export class Labels {
  enabled = true;
  private readonly items: { el: HTMLElement; s: Station; at: Vector3; major: boolean; w: number }[] = [];
  private readonly tag = document.createElement("div");
  private readonly p = new Vector3();
  private readonly panels = document.querySelectorAll<HTMLElement>(".glass, #open button");
  private covered: [number, number, number, number][] = [];
  private age = 99;

  constructor(net: Network) {
    const root = document.querySelector("#labels")!;
    for (const list of net.byId.values()) {
      const s = list[0];
      const el = document.createElement("div");
      el.textContent = s.name;
      el.style.setProperty("--c", s.line.colour);
      root.append(el);
      const ends = s.index === 0 || s === s.line.stations[s.line.stations.length - 1];
      const top = Math.max(...list.map((x) => x.rail));
      this.items.push({ el, s, at: new Vector3(s.x, Math.max(9, top + 13), s.z), major: list.length > 1 || ends, w: el.offsetWidth });
    }
    // Interchanges and termini claim their space first.
    this.items.sort((a, b) => Number(b.major) - Number(a.major));
    this.tag.className = "train";
    this.tag.hidden = true;
    root.append(this.tag);
  }

  /** The station whose name is at this point of the screen. */
  under(x: number, y: number): string | null {
    const hit = this.items.find(({ el }) => {
      if (el.hidden) return false;
      const r = el.getBoundingClientRect();
      return x > r.left - 4 && x < r.right + 4 && y > r.top - 6 && y < r.bottom + 6;
    });
    return hit?.s.id ?? null;
  }

  update(env: Env, camera: PerspectiveCamera, w: number, h: number, train: TrainView | null): void {
    // Names never sit under a panel. Measuring is slow, so only now and then.
    if (++this.age > 20) {
      this.age = 0;
      this.covered = [...this.panels].map((e) => e.getBoundingClientRect()).filter((r) => r.width).map((r) => [r.x, r.y, r.width, r.height]);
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
      const text = `To ${train.state.to.name}`;
      if (this.tag.textContent !== text) this.tag.textContent = text;
      this.tag.style.setProperty("--c", train.state.line.colour);
      this.tag.hidden = false;
      place(this.tag, this.p.clone().copy(train.centre).setY(Math.max(train.centre.y, 0) + 9), this.tag.offsetWidth, Infinity);
    } else this.tag.hidden = true;
    const on = this.enabled && !env.underground;
    for (const i of this.items) {
      if (on) place(i.el, i.at, i.w, i.major ? Infinity : 9000);
      else i.el.hidden = true;
    }
  }
}
