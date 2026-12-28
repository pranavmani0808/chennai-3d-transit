import type { Trip } from "../sim/fares.ts";
import type { Station } from "../sim/network.ts";
import { platformOf, terminus } from "../sim/platforms.ts";
import { nameOf, tr } from "./lang.ts";

interface Access {
  /** A lift is listed between the street and the ticket hall. */
  street: boolean;
  /** Entrances with a lift, where they are named. */
  doors: string[];
  /** Platforms with a lift; 0 is a lift to "the platform", with no number. */
  platforms: number[];
  phone: string | null;
  /** The page covers this line only. */
  only?: string;
}
interface AccessJson {
  /** When CMRL's pages were read, as 2026-12-28. */
  read: string;
  stations: Record<string, Access>;
}

const HELPLINE = "18604251515";
const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const call = (n: string) => `<a href="tel:${n}">${n.replace(/^(044)(\d{4})(\d{4})$/, "$1 $2 $3").replace(/^(1860)(\d{3})(\d{4})$/, "$1 $2 $3")}</a>`;

/** Whether CMRL lists lifts at each point of a trip. It never fills a gap: what is not listed is "not confirmed". */
export class Lifts {
  private readonly data: AccessJson;

  constructor(data: AccessJson) {
    this.data = data;
  }

  static async load(base: string): Promise<Lifts> {
    const res = await fetch(`${base}access.json`);
    if (!res.ok) throw new Error(`access.json: HTTP ${res.status}`);
    return new Lifts((await res.json()) as AccessJson);
  }

  /** A lift is listed to the platform for this line and direction. */
  private reaches(s: Station, dir: number): boolean {
    const a = this.data.stations[s.id];
    if (!a || (a.only && a.only !== s.line.id)) return false;
    const n = platformOf(s, dir);
    return a.platforms.includes(0) || (n ? a.platforms.includes(n) : a.platforms.length > 0);
  }

  html(legs: Trip["legs"]): string {
    const way = (l: Trip["legs"][number]) => Math.sign(l.to.index - l.from.index);
    const step = (s: Station, title: string, ok: boolean, text: string) => {
      const phone = this.data.stations[s.id]?.phone;
      return { ok, html: `<li class="${ok ? "yes" : "ask"}"><b class="do">${title}</b>${ok ? text : `<b>${tr("Not confirmed.")}</b> ${tr("Chennai Metro's page does not list a lift for every part of this station.")}`} <span>${phone ? tr("Station phone: {n}", { n: call(phone) }) : tr("Helpline: {n}", { n: call(HELPLINE) })}</span></li>` };
    };
    const street = (s: Station) => {
      const doors = this.data.stations[s.id]?.doors ?? [];
      return doors.length ? tr(doors.length > 1 ? "Lifts at entrances {n}." : "Lift at entrance {n}.", { n: doors.join(", ") }) : tr("A lift from the street is listed. Ask staff which entrance.");
    };
    const ends = (s: Station, dir: number, title: string) => step(s, tr(title, { s: h(nameOf(s)) }), !!this.data.stations[s.id]?.street && this.reaches(s, dir), `${street(s)} ${tr("There is also a lift to the platform.")}`);
    const steps = legs.flatMap((l, i) => {
      if (!i) return [ends(l.from, way(l), "Start at {s}")];
      const off = legs[i - 1];
      return [step(l.from, tr("Change at {s}", { s: h(nameOf(l.from)) }), this.reaches(off.to, way(off)) && this.reaches(l.from, way(l)), tr("Lifts are listed for both platforms."))];
    });
    const last = legs[legs.length - 1];
    // At a terminus trains may use either platform, so ask for the one they arrive on where it has a number.
    const arrive = terminus(last.to, way(last)) === last.to ? -way(last) : way(last);
    steps.push(ends(last.to, arrive, "Get off at {s}"));
    const all = steps.every((s) => s.ok);
    const [y, m, d] = this.data.read.split("-").map(Number);
    return `<h3>${tr("Step-free route")}</h3><p class="${all ? "yes" : "ask"}"><b>${tr(all ? "Lifts are listed for the whole trip." : "Some parts are not confirmed.")}</b></p><ol class="steps">${steps.map((s) => s.html).join("")}</ol>
      <p class="note">${tr("From Chennai Metro's station pages, read on {d}. Not checked on site. A lift can be out of service, so call before you travel.", { d: `${d}/${m}/${y}` })}</p>`;
  }
}
