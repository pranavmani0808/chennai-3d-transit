import { TRAIN_LOOKS, type TrainLook } from "../sim/local.ts";
import { tr } from "../ui/lang.ts";

/** What the map is showing: all of Chennai from above, or one way of travelling from close by. */
export type Mode = "city" | "metro" | "bus" | "rail";

/** The one way of travelling to show, or null for all three. */
export type Only = Exclude<Mode, "city"> | null;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export interface Riding {
  colour: string;
  title: string;
  say: string;
  /** Where it starts, where it goes next and where it ends, each with its time. */
  stops?: [label: string, name: string, time: string][];
  /** The map was moved away from it. */
  lost: boolean;
  /** How many trains are out, on a phone, where the header has no room for it. */
  count?: string;
  /** A local train: how long it is, and the kind it is shown as. */
  coaches?: number;
  look?: TrainLook;
}

const LOOKS: Record<TrainLook, string> = { purple: "White and purple", grey: "Grey and yellow", green: "Cream and green", ac: "AC, silver and blue" };

/** The buttons that fly down into the metro, the buses or the railway, and the note about the train being followed. */
export class RidePanel {
  mode: Mode | null = "city";
  private wait = 0;

  constructor(choose: (m: Mode) => void, another: () => void, again: () => void, more: () => void, looks: (l: TrainLook) => void) {
    document.body.dataset.ride = "city";
    document.querySelectorAll<HTMLElement>("[data-mode]").forEach((b) => (b.onclick = () => choose(b.dataset.mode as Mode)));
    $("#ride-next").onclick = another;
    $("#ride-again").onclick = () => {
      again();
      this.wait = 0;
    };
    $("#ride-more").onclick = more;
    $("#ride-say").addEventListener("change", (e) => {
      const list = e.target as HTMLSelectElement;
      looks(list.value as TrainLook);
      list.blur();
      this.wait = 0;
    });
  }

  set(mode: Mode | null): void {
    this.mode = mode;
    this.wait = 0;
    // A metro station or train opened from the map has the metro's options.
    document.body.dataset.ride = mode ?? "metro";
    document.querySelectorAll<HTMLElement>("[data-mode]").forEach((b) => (b.dataset.mode === "city" ? (b.hidden = mode === "city") : b.setAttribute("aria-pressed", String(b.dataset.mode === mode))));
    $("#ride").hidden = mode !== "metro" && mode !== "rail";
  }

  /** `now` says what is being followed, or why nothing is, and `any` whether there are trains to choose from. */
  update(dt: number, now: () => Riding | string, any: () => boolean): void {
    if ($("#ride").hidden || (this.wait -= dt) > 0) return;
    this.wait = 0.5;
    const r = now();
    // Rebuilding the list would shut it while someone chooses.
    if (document.activeElement?.id === "ride-look" && this.mode === "rail" && typeof r !== "string") return;
    const kinds = typeof r === "string" || !r.look ? "" : `<p class="look"><label for="ride-look">${tr("{n} coaches", { n: r.coaches! })}</label> <select id="ride-look" title="${tr("The timetable does not say which kind of train runs.")}">${TRAIN_LOOKS.map((l) => `<option value="${l}"${l === r.look ? " selected" : ""}>${h(tr(LOOKS[l]))}</option>`).join("")}</select></p>`;
    const html = typeof r === "string" ? `<p>${h(r)}</p>` : `<p><i class="dot" style="--c:${r.colour}"></i><b>${h(r.title)}</b>${r.count ? `<span class="count">${h(r.count)}</span>` : ""}</p>${r.say && `<p>${h(r.say)}</p>`}${r.stops ? `<dl>${r.stops.map(([label, name, time]) => `<dt>${h(label)}</dt><dd><b>${h(name)}</b> <span>${h(time)}</span></dd>`).join("")}</dl>` : ""}${kinds}<p class="note">${tr("Timetable estimate, not live tracking.")}</p>`;
    const box = $("#ride-say");
    if (box.dataset.html !== html) box.innerHTML = box.dataset.html = html;
    $("#ride-next").hidden = !any();
    $("#ride-again").hidden = typeof r === "string" || !r.lost;
    $("#ride-more").hidden = typeof r === "string" || !r.stops;
  }
}
