import type { Station } from "../sim/network.ts";
import { platformOf } from "../sim/platforms.ts";
import type { LineTimetable } from "../sim/timetable.ts";

/** A flat view of an underground station from above: two platforms, two tracks and the live trains. */
const W = 380;
const H = 140;
/** Pixels per metre along the track, and the train as drawn. */
const K = 1.3;
const COACH = 22;
const COACHES = 4;
/** Trains keep left, so those heading right use the upper track. */
const TRACK = { 1: 44, [-1]: 74 } as const;

export function platformsHtml(s: Station, short: (name: string) => string, escape: (s: string) => string): string {
  const open = s.line.stations.filter((x) => x.stop);
  const label = (dir: 1 | -1) => {
    const end = dir > 0 ? open[open.length - 1] : open[0];
    if (end === s) return "Trains end here";
    const n = platformOf(s, dir);
    const to = `${n ? `Platform ${n}, to` : "To"} ${short(end.name)}`;
    return dir > 0 ? `${to} \u2192` : `\u2190 ${to}`;
  };
  const rail = (y: number) => `<path class="rail" d="M0 ${y + 5}H${W}M0 ${y + 17}H${W}"/>`;
  const platform = (y: number, dir: 1 | -1) =>
    `<rect class="platform" x="60" y="${y}" width="${W - 120}" height="30" rx="4"/><path class="edge" d="M64 ${dir > 0 ? y + 27 : y + 3}H${W - 64}"/><text x="${W / 2}" y="${y + (dir > 0 ? 17 : 21)}">${escape(label(dir))}</text>`;
  return `<figure class="plan" style="--c:${s.line.colour}"><figcaption>${s.line.name} platforms</figcaption>
    <svg viewBox="0 0 ${W} ${H}" role="img" data-line="${s.line.id}" aria-label="${escape(`${s.line.name}: ${label(1)} on one track, ${label(-1)} on the other`)}">
    ${platform(8, 1)}${rail(TRACK[1])}${rail(TRACK[-1])}${platform(102, -1)}<g class="trains"></g></svg></figure>`;
}

/** Put the trains where they are now. Call every frame. */
export function moveTrains(card: HTMLElement, here: Station[], tables: LineTimetable[]): void {
  for (const svg of card.querySelectorAll<SVGSVGElement>(".plan svg")) {
    const s = here.find((x) => x.line.id === svg.dataset.line)!;
    const layer = svg.querySelector(".trains")!;
    const near = tables.find((t) => t.line === s.line)!.trains.filter((t) => t.running && Math.abs(t.d - s.d) * K < W / 2 + (COACHES * COACH * K) / 2);
    while (layer.children.length > near.length) layer.lastElementChild!.remove();
    while (layer.children.length < near.length) layer.insertAdjacentHTML("beforeend", trainSvg());
    near.forEach((t, i) => {
      const g = layer.children[i] as SVGGElement;
      // Facing left is the same drawing turned round, which also puts the doors on its own platform's side.
      g.setAttribute("transform", `translate(${(W / 2 + (t.d - s.d) * K).toFixed(1)} ${TRACK[t.dir] + 11}) rotate(${t.dir > 0 ? 0 : 180})`);
      g.style.setProperty("--open", t.door.toFixed(2));
      g.dataset.id = t.id;
    });
  }
}

function trainSvg(): string {
  const w = COACH * K;
  let out = "";
  for (let i = 0; i < COACHES; i++) {
    const x = (i - COACHES / 2) * w;
    out += `<rect class="coach" x="${x + 0.8}" y="-10" width="${w - 1.6}" height="20" rx="${i === COACHES - 1 || i === 0 ? 5 : 2}"/>`;
    for (const f of [0.28, 0.72]) out += `<rect class="door" x="${x + w * f - 3}" y="-11" width="6" height="4"/>`;
  }
  return `<g>${out}<path class="nose" d="M${2 * w - 9} -6L${2 * w - 3} 0L${2 * w - 9} 6"/></g>`;
}
