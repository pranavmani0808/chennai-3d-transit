import { chennaiNow } from "../sim/clock.ts";
import type { Network } from "../sim/network.ts";
import type { LineTimetable } from "../sim/timetable.ts";
import { lastTrip, untilTonight } from "../sim/trips.ts";
import { nameOf, onLang, tr } from "./lang.ts";
import { voice } from "./voice.ts";

/** Get to the station this long before the train (s). */
const SPARE = 300;
/** Start reminding this long before it is time to leave (s). */
const EARLY = 1800;

const h = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

interface Saved {
  from: string;
  to: string;
  /** When to leave, in real time (ms). */
  leave: number;
}

const read = (): Saved | null => {
  try {
    const s = JSON.parse(localStorage.getItem("last") ?? "null") as Partial<Saved> | null;
    return s && typeof s.from === "string" && typeof s.to === "string" && typeof s.leave === "number" ? (s as Saved) : null;
  } catch {
    return null;
  }
};

/** The last train for a trip, and a reminder to leave in time. It goes by the real clock, whatever time the map shows. */
export class LastTrain {
  private readonly net: Network;
  private readonly tables: LineTimetable[];
  private readonly clockAt: (s: number) => string;
  private readonly box = document.querySelector<HTMLElement>("#remind")!;
  private saved: Saved | null;
  private spoken = false;

  constructor(net: Network, tables: LineTimetable[], clockAt: (s: number) => string, show: (from: string, to: string) => void) {
    this.net = net;
    this.tables = tables;
    this.clockAt = clockAt;
    this.saved = read();
    if (this.saved && !(net.byId.has(this.saved.from) && net.byId.has(this.saved.to))) this.saved = null;
    document.querySelector("#ticket")!.addEventListener("click", (e) => this.press((e.target as HTMLElement).closest<HTMLElement>("[data-last]")));
    this.box.addEventListener("click", (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>("[data-remind]")?.dataset.remind;
      if (act === "show" && this.saved) show(this.saved.from, this.saved.to);
      if (act === "stop") this.keep(null);
    });
    onLang(() => this.check());
    setInterval(() => this.check(), 10_000);
    // A phone sleeps its timers; look again as soon as the page is back.
    document.addEventListener("visibilitychange", () => this.check());
  }

  private name(id: string): string {
    return nameOf(this.net.byId.get(id)![0]);
  }

  /** When to leave for the last train, given the time needed to reach the station (s). */
  private plan(from: string, to: string, reach: number): { train: number; leave: number } | null {
    const trip = lastTrip(this.net, this.tables, from, to);
    return trip && { train: trip[0].leave, leave: trip[0].leave - SPARE - reach };
  }

  html(from: string, to: string, reach = 0): string {
    const p = this.plan(from, to, reach);
    if (!p) return "";
    const gone = untilTonight(p.leave, chennaiNow()) <= 0;
    const on = this.saved?.from === from && this.saved.to === to;
    const data = `data-from="${from}" data-to="${to}" data-reach="${Math.round(reach)}"`;
    return `<div class="last"><p><b>${tr("Leave by {t} for the last train.", { t: this.clockAt(p.leave) })}</b> ${tr("It leaves {s} at {t}.", { s: h(this.name(from)), t: this.clockAt(p.train) })}</p>
      ${gone ? `<p>${tr("It is too late for tonight's last train.")}</p>` : `<div class="acts"><button type="button" data-last="remind" aria-pressed="${on}" ${data}>${tr(on ? "Reminder is on" : "Remind me")}</button><button type="button" data-last="calendar" ${data}>${tr("Add to calendar")}</button></div>
      <p class="note">${tr("The reminder shows while this page is open. The calendar works with the page closed.")}</p>`}</div>`;
  }

  private press(b: HTMLElement | null): void {
    if (!b) return;
    const { from, to, reach, last } = b.dataset as Record<string, string>;
    const p = this.plan(from, to, Number(reach));
    if (!p) return;
    const leave = Date.now() + untilTonight(p.leave, chennaiNow()) * 1000;
    if (last === "calendar") return this.calendar(from, to, leave, p.train);
    const on = this.saved?.from === from && this.saved.to === to;
    this.keep(on ? null : { from, to, leave });
    b.setAttribute("aria-pressed", String(!on));
    b.textContent = tr(on ? "Remind me" : "Reminder is on");
  }

  private keep(s: Saved | null): void {
    this.saved = s;
    this.spoken = false;
    try {
      if (s) localStorage.setItem("last", JSON.stringify(s));
      else localStorage.removeItem("last");
    } catch { /* It still works until the page closes. */ }
    this.check();
  }

  /** Show the reminder when it is nearly time, and forget it once it has passed. */
  private check(): void {
    const s = this.saved;
    const left = s ? (s.leave - Date.now()) / 1000 : Infinity;
    if (s && left < -SPARE) return this.keep(null);
    this.box.hidden = left > EARLY;
    if (!s || this.box.hidden) return;
    const at = this.clockAt(chennaiNow(s.leave));
    const say = left > 60 ? tr("Leave by {t} for the last train from {a} to {b}.", { t: at, a: this.name(s.from), b: this.name(s.to) }) : tr("Leave now for the last train from {a} to {b}.", { a: this.name(s.from), b: this.name(s.to) });
    const html = `<p><strong>${h(say)}</strong> ${left > 60 ? tr("{n} min left.", { n: Math.floor(left / 60) }) : ""}</p><button type="button" data-remind="show">${tr("Show trip")}</button><button type="button" class="close" data-remind="stop" aria-label="${tr("Stop this reminder")}">✕</button>`;
    if (this.box.dataset.html !== html) this.box.innerHTML = this.box.dataset.html = html;
    if (voice.on && !this.spoken) voice.speak(voice.words(left > 60 ? "Leave soon for the last train." : "Leave now for the last train."));
    this.spoken = true;
  }

  /** A calendar file whose alarm rings with this page closed. */
  private calendar(from: string, to: string, leave: number, train: number): void {
    const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, "");
    const plain = (s: string) => s.replace(/[\\;,]/g, "\\$&");
    const title = plain(tr("Leave for the last train from {a} to {b}", { a: this.name(from), b: this.name(to) }));
    const text = [
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Chennai Metro 3D//Last train//EN", "BEGIN:VEVENT",
      `UID:${stamp(leave)}-${from}-${to}`, `DTSTAMP:${stamp(Date.now())}`, `DTSTART:${stamp(leave)}`, `DTEND:${stamp(leave + 900_000)}`,
      `SUMMARY:${title}`, `DESCRIPTION:${plain(`${tr("It leaves {s} at {t}.", { s: this.name(from), t: this.clockAt(train) })} ${tr("Timetable estimate, not live tracking.")}`)}`,
      ...[15, 0].flatMap((m) => ["BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${title}`, `TRIGGER:-PT${m}M`, "END:VALARM"]),
      "END:VEVENT", "END:VCALENDAR", "",
    ].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/calendar" }));
    a.download = "last-train.ics";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }
}
