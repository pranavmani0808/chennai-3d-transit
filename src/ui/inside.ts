import type { Station } from "../sim/network.ts";
import { platformOf, terminus } from "../sim/platforms.ts";
import type { LineTimetable } from "../sim/timetable.ts";
import { current, nameOf, tr } from "./lang.ts";
import { height, width } from "./page.ts";

/** Coaches in a train, and the length of one as run in the simulation (m). */
const COACHES = 4;
const COACH = 22;

export interface Room {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One platform with the track behind it. */
interface Row {
  s: Station;
  dir: 1 | -1;
  y: number;
}

/** Steady made-up numbers from 0 to 1, so a redraw looks the same. */
const pick = (n: number) => Math.abs(Math.sin(n * 127.1 + 3.7) * 43758.5) % 1;
const rect = (x: number, y: number, w: number, h: number, cls: string, more = "") => `<rect class="${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(0, w).toFixed(1)}" height="${Math.max(0, h).toFixed(1)}" ${more}/>`;

/**
 * An underground station cut open from the side: street, ticket hall, then a platform for each direction with its live trains.
 * It is a simple drawing. Real stations differ in where the stairs, hall and platforms are.
 */
export class Inside {
  private readonly svg: SVGSVGElement;
  private rows: Row[] = [];
  /** Middle of the platforms (px), pixels per metre, and train height. */
  private mid = 0;
  private k = 1;
  private high = 20;
  /** From the top of a row down to its platform (px). */
  private floor = 0;

  constructor(svg: SVGSVGElement) {
    this.svg = svg;
  }

  draw(here: Station[], room: Room, brief: (s: Station) => string, escape: (s: string) => string): void {
    const [W, H] = [width(), height()];
    const w = Math.min(room.w - 16, 920);
    const x0 = room.x + (room.w - w) / 2;
    const below = here.filter((s) => s.underground && s.stop).sort((a, b) => b.rail - a.rail);
    const n = below.length * 2;

    // Share out the height. On very low screens the ticket hall goes first.
    const high = room.h - 22;
    let sky = Math.min(130, Math.max(50, high * 0.2));
    let hall = Math.min(92, Math.max(34, high * 0.16));
    const soil = 10;
    if ((high - sky - hall - soil) / n < 32) hall = 0;
    const row = Math.min(185, (high - sky - hall - soil) / n);
    sky += high - sky - hall - soil - row * n;
    const street = room.y + sky;
    const top = street + soil;
    const first = top + hall;
    const end = first + row * n;
    const core = Math.min(92, Math.max(46, w * 0.13));
    const px = x0 + core;
    const pw = w - core;
    const small = row < 60;
    const board = small ? 14 : 22;
    const deck = small ? 5 : 9;
    this.high = Math.min(66, row * 0.42, row - deck - board - 6);
    this.floor = row - deck;
    this.k = (pw * 0.9) / (COACHES * COACH);
    this.mid = px + pw / 2;
    this.rows = below.flatMap((s, i) => ([1, -1] as const).map((dir, j) => ({ s, dir, y: first + (i * 2 + j) * row })));

    let out = `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop class="sky-a"/><stop offset="1" class="sky-b"/></linearGradient></defs>`;
    out += rect(0, 0, W, street, "", `fill="url(#sky)"`);
    for (let x = -20, i = 0; x < W; i++) {
      const [bw, bh] = [46 + pick(i) * 70, Math.min(sky * 0.85, 30 + pick(i + 50) * 110)];
      out += rect(x, street - bh, bw, bh, "block");
      for (let wy = street - bh + 9; wy < street - 14; wy += 16) for (let wx = x + 8; wx < x + bw - 10; wx += 15) out += rect(wx, wy, 7, 8, pick(wx + wy) > 0.45 ? "pane on" : "pane");
      x += bw + 6 + pick(i + 90) * 26;
    }
    out += rect(0, street, W, H - street, "earth") + rect(0, street, W, 6, "road");
    for (let i = 0; i < 70; i++) out += `<ellipse class="stone" cx="${(pick(i) * W).toFixed(0)}" cy="${(street + 24 + pick(i + 200) * (H - street)).toFixed(0)}" rx="${(3 + pick(i + 300) * 9).toFixed(1)}" ry="${(2 + pick(i + 400) * 4).toFixed(1)}"/>`;

    // Tunnels run the whole width; the station box sits over them.
    for (const { y } of this.rows) out += rect(0, y + row * 0.3, W, row * 0.7, "tunnel") + rect(0, y + row - 5, W, 2, "rail");
    out += rect(x0 - 5, top - 5, w + 10, end - top + 10, "wall") + rect(x0, top, w, end - top, "space");
    if (hall) {
      const floor = first - 4;
      const tall = Math.min(26, hall * 0.5);
      out += rect(x0, floor, w, 4, "slab");
      const booth = Math.min(130, pw * 0.3);
      out += rect(px + pw * 0.62, floor - hall * 0.62, booth, hall * 0.62, "booth") + rect(px + pw * 0.62 + 6, floor - hall * 0.62 + (hall > 60 ? 20 : 15), booth - 12, hall * 0.2, "glass-pane");
      out += `<text class="${hall > 60 ? "" : "tiny"}" x="${px + pw * 0.62 + booth / 2}" y="${floor - hall * 0.62 + (hall > 60 ? 15 : 11)}">${tr("Tickets")}</text>`;
      for (let i = 0; i < 5; i++) out += rect(px + pw * 0.2 + i * 17, floor - tall * 0.6, 8, tall * 0.6, "gate") + rect(px + pw * 0.2 + i * 17, floor - tall * 0.6, 8, 3, "", `fill="${here[0].line.colour}"`);
      for (let i = 0; i < 4; i++) out += person(px + pw * (0.1 + pick(i + 7) * 0.5), floor, tall, i);
      if (hall > 60) out += `<text class="dark start" x="${px + 10}" y="${top + 16}">${tr("Ticket hall")}</text>`;
    }
    this.rows.forEach(({ s, dir, y }, i) => {
      const floor = y + this.floor;
      const last = terminus(s, dir) === s;
      const no = platformOf(s, dir);
      const to = last ? tr("Trains end here") : current() === "ta" && width() < 500 ? `→ ${brief(terminus(s, dir))}` : tr(no ? "Platform {n} to {s}" : "To {s}", { n: no ?? "", s: brief(terminus(s, dir)) });
      out += rect(x0, y, w, 4, "slab") + rect(px, y + row * 0.62, pw, 4, "", `fill="${s.line.colour}"`);
      if (row > 90) out += `<text class="dark" x="${this.mid}" y="${y + this.floor - this.high - 8}">${escape(nameOf(s))}</text>`;
      out += `<g class="trains" data-row="${i}"></g>`;
      out += rect(px, floor, pw, deck, "slab platform", `data-row="${i}"`) + rect(px, floor, pw, 2.5, "edge");
      for (let p = 0; p < (small ? 4 : 7); p++) out += person(px + pw * (0.05 + ((p + pick(p + i * 9)) / (small ? 4 : 7)) * 0.9), floor, this.high * 0.62, p + i * 5);
      out += rect(px + 6, y + 4, pw - 12, board, "board", `rx="4"`) + rect(px + 6, y + 4, 5, board, "", `fill="${s.line.colour}"`);
      out += `<text class="start ${small || (current() === "ta" && width() < 360) ? "tiny" : ""}" x="${px + 18}" y="${y + 4 + board * 0.7}" data-name="${i}" data-full="${to}" data-short="${tr("To {s}", { s: brief(terminus(s, dir)) })}">${to}</text><text class="end time ${small || (current() === "ta" && width() < 360) ? "tiny" : ""}" x="${px + pw - 14}" y="${y + 4 + board * 0.7}" data-time="${i}"></text>`;
    });
    // Stairs from the street to every level.
    out += rect(x0, top, core, end - top, "core");
    const levels = [street, ...(hall ? [first - 4] : []), ...this.rows.map((r) => r.y + this.floor)];
    for (let i = 1; i < levels.length; i++) out += stairs(x0 + 5, core - 10, levels[i - 1], levels[i], i % 2 === 1);
    for (const y of levels.slice(1)) out += rect(x0, y, core, 4, "slab");
    // The way in from the street.
    const roof = Math.min(38, sky * 0.62);
    out += rect(x0 + 3, street - 1, core - 6, soil + 2, "core") + rect(x0 + 2, street - roof, 3, roof, "post") + rect(x0 + core - 5, street - roof, 3, roof, "post");
    out += rect(x0 - 5, street - roof - 5, core + 10, 7, "", `rx="3" fill="${here[0].line.colour}"`) + `<text class="tiny sign" x="${x0 + core / 2}" y="${street - roof + 13}">${tr("METRO")}</text>`;
    out += `<text class="soft" x="${x0 + w / 2}" y="${end + 19}">${tr("Simple drawing, not the exact layout")}</text>`;
    this.svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    this.svg.setAttribute("aria-label", tr("Inside {s}: street entrance, ticket hall and {n} platforms with live trains", { s: nameOf(here[0]), n }));
    this.svg.innerHTML = out;
  }

  /** Put the trains where they are now. Call every frame. */
  move(tables: LineTimetable[]): void {
    this.rows.forEach(({ s, dir, y }, i) => {
      const layer = this.svg.querySelector(`.trains[data-row="${i}"]`)!;
      const reach = width() / this.k;
      const near = tables.find((t) => t.line === s.line)!.trains.filter((t) => t.running && t.dir === dir && Math.abs(t.d - s.d) < reach);
      while (layer.children.length > near.length) layer.lastElementChild!.remove();
      while (layer.children.length < near.length) layer.insertAdjacentHTML("beforeend", trainSvg(this.k * COACH, this.high, s.line.colour));
      near.forEach((t, j) => {
        const g = layer.children[j] as SVGGElement;
        g.setAttribute("transform", `translate(${(this.mid + (t.d - s.d) * this.k).toFixed(1)} ${(y + this.floor + 2).toFixed(1)}) scale(${dir} 1)`);
        g.style.setProperty("--open", t.door.toFixed(2));
        g.dataset.id = t.id;
      });
    });
  }

  /** Fill in the boards over the platforms. */
  boards(times: (s: Station, to: Station) => string): void {
    this.rows.forEach(({ s, dir }, i) => {
      const to = terminus(s, dir);
      const say = to === s ? "" : times(s, to);
      const text = this.svg.querySelector<SVGTextElement>(`[data-time="${i}"]`)!;
      if (text.dataset.say === say) return;
      text.textContent = text.dataset.say = say;
      // Leave out the platform number where the name and the times would run into each other.
      const name = this.svg.querySelector<SVGTextElement>(`[data-name="${i}"]`)!;
      name.textContent = name.dataset.full!;
      const clash = () => to !== s && name.getBoundingClientRect().right + 6 > text.getBoundingClientRect().left;
      if (clash()) name.textContent = name.dataset.short!;
      // "No trains now" in Tamil is too long for a small phone. The card says it too.
      if (clash()) text.textContent = "–";
    });
  }
}

function person(x: number, floor: number, tall: number, n: number): string {
  const r = tall * 0.15;
  return `<g class="p${n % 5}">${rect(x - tall * 0.15, floor - tall * 0.7, tall * 0.3, tall * 0.7, "body", `rx="${(tall * 0.1).toFixed(1)}"`)}<circle class="head" cx="${x.toFixed(1)}" cy="${(floor - tall * 0.7 - r).toFixed(1)}" r="${r.toFixed(1)}"/></g>`;
}

/** A flight of steps with a handrail. */
function stairs(x: number, w: number, y0: number, y1: number, right: boolean): string {
  const n = Math.max(4, Math.round((y1 - y0) / 7));
  const at = (i: number) => (right ? x + (w * i) / n : x + w - (w * i) / n).toFixed(1);
  let d = `M${at(0)} ${y0.toFixed(1)}`;
  for (let i = 1; i <= n; i++) d += `H${at(i)}V${(y0 + ((y1 - y0) * i) / n).toFixed(1)}`;
  const up = Math.min(12, (y1 - y0) * 0.3);
  return `<path class="stairs" d="${d}"/><path class="handrail" d="M${at(0)} ${(y0 - up).toFixed(1)}L${at(n)} ${(y1 - up).toFixed(1)}"/>`;
}

/** A train seen from the side, its middle at 0 and the platform at 0, facing right. */
function trainSvg(coach: number, high: number, colour: string): string {
  let out = "";
  const door = Math.min(coach * 0.16, high * 0.55);
  for (let i = 0; i < COACHES; i++) {
    const x = (i - COACHES / 2) * coach;
    const [a, b] = [x + 1, coach - 2];
    out += rect(a, -high, b, high, "coach", `rx="${i === 0 || i === COACHES - 1 ? 6 : 2}"`) + rect(a, -high * 0.3, b, high * 0.12, "", `fill="${colour}"`);
    for (const f of [0.06, 0.4, 0.8]) out += rect(x + coach * f, -high * 0.76, coach * (f === 0.4 ? 0.2 : 0.14), high * 0.32, "pane on");
    for (const f of [0.3, 0.7]) {
      const c = x + coach * f;
      out += rect(c - door / 2, -high * 0.84, door, high * 0.84, "doorway");
      out += [-1, 1].map((side) => rect(side < 0 ? c - door / 2 : c, -high * 0.84, door / 2, high * 0.84, "leaf", `style="--by:${(side * door * 0.46).toFixed(1)}px"`)).join("");
    }
  }
  const nose = (COACHES / 2) * coach;
  return `<g>${out}${rect(nose - 8, -high * 0.8, 6, high * 0.4, "screen", `rx="2"`)}<circle class="lamp" cx="${nose - 3}" cy="${(-high * 0.18).toFixed(1)}" r="2.2"/></g>`;
}
