// Goes through the built app the way a passenger would, on several screens: node tests/user.mjs [group]
// Writes shots/user-*.png to look at.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { chromium, webkit } from "playwright";
import { preview } from "vite";
import cfg from "../config/geo.json" with { type: "json" };

await mkdir("shots", { recursive: true });
const port = 6100 + (process.pid % 300);
const server = await preview({ preview: { port, strictPort: true }, logLevel: "error" });
const browser = await chromium.launch({ channel: "chromium", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
// What is kept for offline use would answer in place of the replies that the tests make up.
const plainPage = browser.newPage.bind(browser);
browser.newPage = (options) => plainPage({ serviceWorkers: "block", ...options });
const DESK = { viewport: { width: 1440, height: 900 } };
const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };
let failed = 0;
/** SLOW=4 waits four times as long and opens one page at a time, for a computer that is busy with something else. */
const SLOW = Number(process.env.SLOW) || 1;

async function open(query, options, before, engine = browser) {
  const page = await engine.newPage(options);
  page.setDefaultTimeout(8000 * SLOW);
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && page.errors.push(m.text()));
  await before?.(page);
  // Those that name no map are about the first 3D city.
  await page.goto(`http://localhost:${port}/?shot&${/view=/.test(query) ? "" : "view=3d&"}${query}`);
  await page.waitForFunction(() => window.__metro?.stats.ready, null, { timeout: 40_000 });
  await page.waitForTimeout(500);
  return page;
}
async function check(name, run) {
  try {
    const note = await run();
    console.log(`ok    ${name}${note ? `  (${note})` : ""}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}: ${e.message.slice(0, 500)} ${e.stack.match(/user\.mjs:\d+/g)?.join(" ") ?? ""}`);
  }
}
/** Opens the Filters panel if it is closed. */
const filters = async (page) => { if (!(await page.isVisible("#view"))) await page.click("#filters"); };
const text = (page, sel) => page.locator(sel).innerText();
const shot = (page, name) => page.screenshot({ path: `shots/user-${name}.png` });
const until = (page, fn, arg, options) => page.waitForFunction(fn, arg ?? null, options?.timeout ? { ...options, timeout: options.timeout * SLOW } : options);
/** Pretend it is this time in Chennai. */
const at = (hhmm) => (page) =>
  page.addInitScript((t) => {
    const real = Date.now;
    const [h, m] = t.split(":").map(Number);
    const now = (real() / 1000 + 19800) % 86400;
    const shift = (h * 3600 + m * 60 - now) * 1000;
    Date.now = () => real() + shift;
  }, hhmm);
/** Panels that overlap each other or leave the screen, and page errors. */
const layout = async (page) => {
  const bad = await page.evaluate(() => {
    const all = [...document.querySelectorAll(".glass, #modes, #ask, #credits, #open button, #inside button")].filter((e) => getComputedStyle(e).visibility === "visible").filter((e) => { const bar = document.querySelector("#open"); const r = e.getBoundingClientRect(); return !bar.contains(e) || bar.scrollWidth <= bar.clientWidth || (r.left > 0 && r.right < innerWidth); }).map((e) => [e.id, e.getBoundingClientRect()]).filter(([, r]) => r.width && r.height);
    const out = [];
    for (const [id, r] of all) if (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) out.push(`${id} leaves the screen`);
    all.forEach(([a, r], i) => all.slice(i + 1).forEach(([b, s]) => {
      // On a very low screen the open ticket is meant to lie over the header.
      if (innerHeight <= 500 && a === "top" && b === "ticket") return;
      if (r.left < s.right - 1 && s.left < r.right - 1 && r.top < s.bottom - 1 && s.top < r.bottom - 1) out.push(`${a} overlaps ${b}`);
    }));
    const [n, l] = ["#count", "#per-line li"].map((s) => document.querySelector(s).getBoundingClientRect());
    const words = document.querySelector("#count span").getBoundingClientRect();
    if (Math.abs(n.top - l.top) < 14 && words.right > l.left) out.push("train counts overlap");
    const price = document.querySelector(".price")?.getBoundingClientRect(), sheet = document.querySelector("#ticket").getBoundingClientRect();
    if (price && sheet.height && price.bottom > sheet.bottom) out.push("price hidden below the fold");
    for (const b of document.querySelectorAll("button, .next li, .stub, h1")) if (b.offsetWidth && b.scrollWidth > b.clientWidth + 1) out.push(`cut off: ${b.textContent.slice(0, 30)}`);
    // A name that is wider than its own room runs into the time beside it.
    for (const b of document.querySelectorAll(".stops span, #ride dd b, #ride dd span")) if (b.offsetWidth && b.scrollWidth > b.clientWidth + 1) out.push(`runs into the next: ${b.textContent.slice(0, 30)}`);
    const say = document.querySelector("#ride-say")?.textContent ?? "";
    if (/&#?\w+;/.test(say)) out.push(`code in the text: ${say.match(/&#?\w+;/)[0]}`);
    if (document.querySelector("#inside.flat")?.offsetWidth) for (const t of document.querySelectorAll("#inside [data-time]")) if (t.textContent && document.querySelector(`#inside [data-name="${t.dataset.time}"]`).getBoundingClientRect().right > t.getBoundingClientRect().left) out.push(`platform board: ${t.textContent} runs into the name`);
    const head = document.querySelector("#top").getBoundingClientRect();
    for (const e of document.querySelectorAll("#top > *")) { const r = e.getBoundingClientRect(); if (r.width && (r.left < head.left || r.right > head.right + 1)) out.push(`${e.id || e.tagName} sticks out of the header`); }
    if (document.documentElement.scrollWidth > innerWidth) out.push("page scrolls sideways");
    return out;
  });
  assert.deepEqual(bad, []);
};
const cam = (page) => page.evaluate(() => { const { view, env } = window.__metro; return { x: view.camera.position.x, y: view.camera.position.y, z: view.camera.position.z, range: env.range, mode: view.mode }; });
const trainSpot = (page, pick) =>
  page.evaluate((src) => {
    const { trains, view } = window.__metro;
    const f = eval(src);
    for (const v of trains.views.filter((v) => v.state.running && f(v))) {
      const p = v.centre.clone().project(view.camera);
      const [x, y] = [((p.x + 1) / 2) * innerWidth, ((1 - p.y) / 2) * innerHeight];
      const named = [...document.querySelectorAll("#labels div")].some((e) => { const r = e.getBoundingClientRect(); return !e.hidden && x > r.left - 8 && x < r.right + 8 && y > r.top - 10 && y < r.bottom + 10; });
      const crowd = trains.views.some((o) => { if (o === v || !o.state.running) return false; const q = o.centre.clone().project(view.camera); return Math.hypot(((q.x + 1) / 2) * innerWidth - x, ((1 - q.y) / 2) * innerHeight - y) < 14; });
      if (!named && !crowd && p.z < 1 && document.elementFromPoint(x, y)?.id === "scene") return { x, y, id: v.state.id };
    }
    return null;
  }, pick);

const groups = {
  async trips() {
    const page = await open("t=12:00&q=low", DESK);
    await page.click("#fare-open");
    await check("ticket: every pair of open stations, both ways", async () => {
      const r = await page.evaluate(() => {
        const [f, t, box, form] = ["#from", "#to", "#fare", "#trip"].map((s) => document.querySelector(s));
        const ids = [...new Set([...f.options].filter((o) => !o.disabled && o.value).map((o) => o.value))];
        const price = {};
        const bad = [];
        const legs = {};
        for (const a of ids) for (const b of ids) {
          f.value = a; t.value = b;
          form.requestSubmit();
          if (a === b) { const s = document.querySelector("#trip-say").textContent; if (!/two different/.test(s)) bad.push(`${a} twice: ${s}`); continue; }
          const s = box.innerText;
          const p = Number(s.match(/₹(\d+)/)?.[1]);
          price[`${a}>${b}`] = p;
          const n = box.querySelectorAll("li").length - 1;
          // Each change says where, and either a platform or what to follow; the last step is the destination.
          const changes = [...box.querySelectorAll(".change")].map((e) => e.innerText);
          if (changes.length !== n - 1 || changes.some((c) => !/^Change at (Alandur|Central|Vadapalani)\s+Get off.*(Platform \d|Follow the signs|display).*Board the (Blue|Green|Yellow) Line train towards /s.test(c))) bad.push(`${a} to ${b}: ${changes}`);
          legs[n] = (legs[n] ?? 0) + 1;
          if (![10, 20, 30, 40, 50].includes(p) || /NaN|undefined|null|\b0 stop|\b0 min/.test(s)) bad.push(`${a} to ${b}: ${s.slice(0, 80)}`);
        }
        for (const k in price) { const [a, b] = k.split(">"); if (price[k] !== price[`${b}>${a}`]) bad.push(`${k} costs ${price[k]} one way, ${price[`${b}>${a}`]} back`); }
        return { bad, trips: Object.keys(price).length, legs };
      });
      assert.deepEqual(r.bad.slice(0, 6), []);
      return `${r.trips} trips, by number of trains taken ${JSON.stringify(r.legs)}`;
    });
    await check("ticket: unopened stations can't be chosen", async () => {
      const off = await page.$$eval("#from option:disabled", (o) => o.map((x) => x.textContent));
      assert.ok(off.length > 0 && off.every((t) => /not open yet/.test(t)));
      return `${off.length} stations`;
    });
    await check("ticket: start not known, so it asks for both", async () => {
      await page.reload();
      await page.waitForFunction(() => window.__metro?.stats.ready);
      assert.equal(await page.isVisible("#ticket"), false);
      await page.click("#fare-open");
      assert.ok((await page.isVisible("#from")) && (await page.isVisible("#to")));
      await page.click('#trip [type="submit"]');
      assert.match(await text(page, "#trip-say"), /Choose a station/);
      await page.selectOption("#from", "chennai-international-airport");
      await page.selectOption("#to", "poonamallee-bypass");
      await page.click('#trip [type="submit"]');
      const go = await text(page, "#fare");
      assert.match(go, /Not valid for travel/);
      assert.equal(await page.locator("#fare .change").count(), 2);
      await shot(page, "three-lines");
      await layout(page);
      await page.click('[data-trip="back"]');
      assert.match(await text(page, "#fare"), /Get off on Platform 3\. Go to Platform 1 on the lower level\. Board the Blue Line train towards .*Airport\./);
    });
    await check("ticket: changing at Central", async () => {
      const trip = async (from, to) => { await page.click('[data-trip="new"]'); await page.selectOption("#from", from); await page.selectOption("#to", to); await page.click('#trip [type="submit"]'); return text(page, "#fare .change"); };
      assert.match(await trip("wimco-nagar-depot", "egmore"), /Change at Central\s+Get off on Platform 5\. Go to the Green Line and check the display for Platform 1 or 2/);
      assert.match(await trip("egmore", "wimco-nagar-depot"), /Change at Central\s+Get off\. Go to Platform 6\./);
    });
    await check("map: every station opens its card", async () => {
      const list = await page.evaluate(() => {
        const n = [...window.__metro.tables].flatMap((t) => t.line.stations.map((s) => ({ id: s.id, name: s.name, stop: s.stop, x: s.x, z: s.z })));
        const xs = n.map((s) => s.x), zs = n.map((s) => s.z);
        const r = document.querySelector("#mini").getBoundingClientRect();
        const b = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
        const k = Math.min((r.width - 32) / (b[1] - b[0]), (r.height - 32) / (b[3] - b[2]));
        return n.map((s) => ({ ...s, px: r.x + r.width / 2 + (s.x - (b[0] + b[1]) / 2) * k, py: r.y + r.height / 2 + (s.z - (b[2] + b[3]) / 2) * k }));
      });
      const bad = [];
      for (const s of list) {
        await page.mouse.click(s.px, s.py);
        const c = await text(page, "#card");
        if (!c.includes(s.name)) bad.push(`${s.name} opened ${c.split("\n").slice(0, 3).join(" ")}`);
        else if (s.stop ? !/Next trains[\s\S]*\d/.test(c) : !/Not open yet/.test(c)) bad.push(`${s.name}: ${c.replace(/\n+/g, " ").slice(0, 120)}`);
      }
      assert.deepEqual(bad.slice(0, 5), []);
      return `${list.length} stations`;
    });
    await check("station card: ticket to and from here", async () => {
      await page.click('#card [data-act="close"]');
      await page.click("#whole");
      await page.waitForTimeout(3300);
      const b = await page.locator("#labels div", { hasText: /^Central$/ }).boundingBox();
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      assert.match(await text(page, "#card"), /Central/);
      await page.click('#card [data-act="to"]');
      assert.equal(await page.inputValue("#to"), "central");
      await page.selectOption("#from", "egmore");
      await page.click('#trip [type="submit"]');
      assert.match(await text(page, "#fare"), /Get off at Central/);
      await shot(page, "station-card");
      await layout(page);
    });
    await check("no page errors", () => assert.deepEqual(page.errors, []));
    await page.close();
  },

  async trains() {
    const page = await open("t=12:00&q=medium", DESK);
    for (const line of ["blue", "green", "yellow"])
      await check(`whole city: tap a ${line} train`, async () => {
        let s = null;
        // Labels or other trains can hide every train of a line for a moment.
        for (let i = 0; i < 10 && !s; i++) {
          if (i) { await page.evaluate(() => window.__metro.clock.setTime(window.__metro.clock.time + 60)); await page.waitForTimeout(400); }
          s = await trainSpot(page, `(v) => v.state.line.id === "${line}"`);
        }
        assert.ok(s, "a train is in view");
        await page.mouse.click(s.x, s.y);
        const c = await text(page, "#card");
        assert.match(c, new RegExp(`${line} line train`, "i"));
        assert.match(c, /Next stop[\s\S]*min/);
        if (line === "blue") await shot(page, "train-card-city");
        await layout(page);
        await page.keyboard.press("Escape");
      });
    await check("next train goes through all running trains", async () => {
      const s = await trainSpot(page, "() => true");
      await page.mouse.click(s.x, s.y);
      const running = Number(await text(page, "#total"));
      const seen = new Set();
      const bad = [];
      for (let i = 0; i < running; i++) {
        await page.click('#card [data-act="next"]');
        const c = await text(page, "#card");
        seen.add(c.split("\n")[0]);
        if (/NaN|undefined|-\d+ min/.test(c)) bad.push(c);
      }
      assert.deepEqual(bad, []);
      assert.ok(running > 20 && seen.size === running, `${seen.size} of ${running}`);
    });
    await check("follow: camera stays with the train at 10x", async () => {
      await filters(page); await page.click('[data-speed="10"]');
      await page.waitForTimeout(5000);
      const off = await page.evaluate(() => { const { view } = window.__metro; return Math.hypot(view.target.x - view.train.centre.x, view.target.z - view.train.centre.z); });
      assert.ok(off < 15, `${off.toFixed(0)} m off`);
      await shot(page, "follow-10x");
    });
    await check("card counts down, train stops at a station with doors open", async () => {
      await filters(page); await page.click('[data-speed="10"]');
      // Both at once: the card can still say "Stopped" as the doors close.
      await until(page, () => /Stopped at/.test(document.querySelector("#card").innerText) && window.__metro.view.train.state.door > 0.9, null, { timeout: 30_000 });
      await until(page, () => /Moving/.test(document.querySelector("#card").innerText));
    });
    await check("cab view and back out", async () => {
      await page.click('#card [data-act="cab"]');
      await page.waitForTimeout(600);
      assert.equal((await cam(page)).mode, "cab");
      await shot(page, "cab");
      await page.click('#card [data-act="release"]');
      const c = await cam(page);
      assert.equal(c.mode, "free");
      assert.ok(c.y > 20, "camera is above the street");
      await page.click('#card [data-act="follow"]');
      assert.equal((await cam(page)).mode, "follow");
      await page.click('#card [data-act="close"]');
      assert.equal(await page.isVisible("#card"), false);
      assert.equal((await cam(page)).mode, "free");
    });
    await check("train card through a turnaround at 60x", async () => {
      await page.click("#whole");
      await page.waitForTimeout(3300);
      const s = await trainSpot(page, `(v) => v.state.line.id === "yellow" && v.state.endIn < 400`);
      const any = s ?? (await trainSpot(page, "(v) => v.state.endIn < 900"));
      assert.ok(any, "a train near its last stop");
      await page.mouse.click(any.x, any.y);
      const was = await text(page, "#card h2");
      await filters(page); await page.click('[data-speed="60"]');
      const said = new Set();
      for (let i = 0; i < 70 && (await text(page, "#card h2")) === was; i++) {
        said.add((await text(page, "#card")).match(/Turning|Stopped|Moving/)?.[0]);
        await page.waitForTimeout(250);
      }
      const now = await text(page, "#card h2");
      assert.equal(now, was.split(" to ").reverse().join(" to "));
      return `${was}, then ${now}`;
    });
    await check("no page errors", () => assert.deepEqual(page.errors, []));
    await page.close();
  },

  async hours() {
    let page = await open("q=low", DESK, at("13:30"));
    await check("opens live at the real time in service hours", async () => {
      assert.match(await text(page, "#clock"), /1:30 PM\s+Now/);
      assert.ok(Number(await text(page, "#total")) > 25);
      assert.equal(await page.isVisible("#closed"), false);
      await layout(page);
      return `${await text(page, "#total")} trains`;
    });
    await page.close();
    page = await open("q=low", DESK, at("02:00"));
    await check("closed at 2 AM: banner, no trains, station card says so", async () => {
      assert.ok(await page.isVisible("#closed"));
      assert.equal(await text(page, "#total"), "0");
      await shot(page, "closed");
      await layout(page);
      const b = await page.locator("#labels div", { hasText: /^Central$/ }).boundingBox();
      await page.mouse.click(b.x + 10, b.y + 8);
      assert.match(await text(page, "#card"), /No trains now/);
      await layout(page);
      await page.click('#card [data-act="close"]');
      await page.click("#preview");
      await until(page, () => Number(document.querySelector("#total").textContent) > 25);
      await filters(page); await page.click("#live");
      await until(page, () => !document.querySelector("#closed").hidden);
    });
    await page.close();
    for (const [t, what] of [["04:58", "first trains"], ["23:05", "last trains"]]) {
      page = await open(`t=${t}&q=low`, DESK);
      await check(`${what}: from ${t} at 60x`, async () => {
        const seen = [];
        if (t === "23:05") {
          const s = await trainSpot(page, "() => true");
          await page.mouse.click(s.x, s.y);
        }
        await filters(page); await page.click('[data-speed="60"]');
        for (let i = 0; i < 130; i++) {
          const r = await page.evaluate(() => [document.querySelector("#clock time").textContent, Number(document.querySelector("#total").textContent), !document.querySelector("#closed").hidden, !document.querySelector("#card").hidden]);
          if (r[1] === 0 && !r[2]) r.push("no trains, no banner");
          if (seen.at(-1)?.[1] !== r[1] || seen.at(-1)?.[2] !== r[2]) seen.push(r);
          await page.waitForTimeout(500);
          if (t === "23:05" && r[2]) break;
          if (t === "04:58" && i > 25) break;
        }
        const line = seen.map((r) => `${r[0]} ${r[1]}${r[2] ? " closed" : ""}${r[4] ? " NOTHING SHOWN" : ""}`).join(", ");
        await shot(page, what.replace(" ", "-"));
        assert.ok(!/NaN|NOTHING/.test(line), line);
        if (t === "23:05") assert.match(line, / 0 closed$/);
        return line;
      });
      await check(`${what}: no page errors`, () => assert.deepEqual(page.errors, []));
      await page.close();
    }
    await check("no connection: a clear message", async () => {
      const p = await browser.newPage(DESK);
      await p.route("**/data/metro.json", (r) => r.abort());
      await p.goto(`http://localhost:${port}/`);
      await p.waitForFunction(() => /could not load/.test(document.querySelector("#loading").innerText), null, { timeout: 10_000 });
      await shot(p, "offline");
      await p.close();
    });
  },

  async view() {
    const page = await open("t=12:00&at=alandur&q=high", DESK);
    await check("mouse: drag moves, wheel zooms, right-drag turns", async () => {
      const a = await cam(page);
      await page.mouse.move(760, 420); await page.mouse.down(); await page.mouse.move(900, 500, { steps: 8 }); await page.mouse.up();
      await page.waitForTimeout(500);
      const b = await cam(page);
      assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 10, "moved");
      assert.equal(await page.isVisible("#card"), false, "a drag must not open a card");
      await page.mouse.wheel(0, 600); await page.waitForTimeout(700);
      const c = await cam(page);
      assert.ok(c.range > b.range * 1.05, "zoomed out");
      await page.mouse.down({ button: "right" }); await page.mouse.move(700, 460, { steps: 8 }); await page.mouse.up({ button: "right" });
      await page.waitForTimeout(500);
      const d = await cam(page);
      assert.ok(Math.abs(d.range - c.range) < c.range * 0.1 && Math.hypot(d.x - c.x, d.z - c.z) > 10, "turned");
    });
    await check("zoom all the way in and out", async () => {
      for (let i = 0; i < 60; i++) await page.mouse.wheel(0, -600);
      await page.waitForTimeout(900);
      const near = await cam(page);
      await shot(page, "zoom-in");
      for (let i = 0; i < 140; i++) await page.mouse.wheel(0, 600);
      await page.waitForTimeout(900);
      const far = await cam(page);
      await shot(page, "zoom-out");
      assert.ok(near.y > 1 && Number.isFinite(far.y));
      return `from ${near.range.toFixed(0)} m to ${(far.range / 1000).toFixed(0)} km`;
    });
    await check("light buttons change the picture", async () => {
      await page.evaluate(() => { const m = window.__metro; m.view.flyTo(0, 0, 0, 600); });
      await page.waitForTimeout(3300);
      const size = new Map();
      for (const [n, l] of [["morning", "7"], ["noon", "12"], ["dusk", "18"], ["night", "22"]]) {
        await filters(page); await page.click(`[data-light="${l}"]`);
        await page.waitForTimeout(1500);
        assert.equal(await page.getAttribute(`[data-light="${l}"]`, "aria-pressed"), "true");
        size.set((await shot(page, `light-${n}`)).toString("base64").slice(2000, 6000), n);
      }
      assert.equal(size.size, 4);
      await page.click('[data-light="clock"]');
    });
    await check("rain, traffic and labels switch on and off", async () => {
      const state = () => page.evaluate(() => ({ rain: window.__metro.env.rain, names: [...document.querySelectorAll("#labels div")].filter((e) => !e.hidden).length }));
      await page.click("#rain"); await page.waitForTimeout(2500);
      assert.ok((await state()).rain > 0.9);
      await page.click("#rain"); await page.waitForTimeout(2500);
      assert.ok((await state()).rain < 0.1);
      assert.ok((await state()).names > 0);
      await page.click("#names"); await page.waitForTimeout(200);
      assert.equal((await state()).names, 0);
      await page.click("#names");
      await page.click("#traffic"); await page.waitForTimeout(200); await page.click("#traffic");
    });
    await check("each quality level draws", async () => {
      for (const q of ["low", "medium", "high"]) { await page.selectOption("#quality", q); await page.waitForTimeout(900); await shot(page, `quality-${q}`); }
    });
    await check("keyboard only: reach and use the buttons", async () => {
      await filters(page);
      await page.focus("#fare-open");
      const seen = [];
      for (let i = 0; i < 32; i++) { await page.keyboard.press("Tab"); seen.push(await page.evaluate(() => document.activeElement.id || document.activeElement.textContent.trim().slice(0, 14))); }
      for (const id of ["filters", "whole", "live", "pause", "rain", "quality"]) assert.ok(seen.includes(id), `${id} not reached: ${seen}`);
      await page.focus("#pause"); await page.keyboard.press("Enter");
      assert.equal(await page.getAttribute("#pause", "aria-pressed").then(() => page.waitForTimeout(400)).then(() => page.getAttribute("#pause", "aria-pressed")), "true");
    });
    for (const [w, h] of [[1920, 1080], [1280, 720], [1100, 700], [1024, 768], [900, 640]])
      await check(`window ${w}x${h}: nothing overlaps, card open too`, async () => {
        await page.setViewportSize({ width: w, height: h });
        await page.evaluate(() => { const m = window.__metro; m.select({ train: m.trains.views.find((v) => v.state.running).state }); });
        await page.waitForTimeout(500);
        await shot(page, `window-${w}`);
        await layout(page);
        await page.keyboard.press("Escape");
        await layout(page);
      });
    await check("no page errors", () => assert.deepEqual(page.errors, []));
    await page.close();
  },

  async phone() {
    let page = await open("t=12:00", PHONE);
    await check("phone: tap a train on the city view", async () => {
      const s = await trainSpot(page, "() => true");
      await page.touchscreen.tap(s.x, s.y);
      assert.match(await text(page, "#card"), /Next stop[\s\S]*min/);
      await layout(page);
      await page.tap('#card [data-act="follow"]');
      await page.waitForTimeout(3300);
      await shot(page, "phone-follow");
      const top = await page.evaluate(() => { const { view } = window.__metro; const p = view.train.centre.clone().project(view.camera); return [((1 - p.y) / 2) * innerHeight, document.querySelector("#card").getBoundingClientRect().top]; });
      assert.ok(top[0] < top[1], `the train is behind the card (${top.map(Math.round)})`);
    });
    await check("phone: cab view", async () => {
      await page.tap('#card [data-act="cab"]');
      await page.waitForTimeout(700);
      await shot(page, "phone-cab");
      await page.tap('#card [data-act="close"]');
      assert.equal(await page.isVisible("#card"), false);
    });
    await check("phone: tabs open, switch and close", async () => {
      for (const t of ["ticket", "next", "track", "map", "view"]) { await page.tap(`button[data-tab="${t}"]:visible`); await page.waitForTimeout(300); assert.ok(await page.isVisible(`#${t}`)); await layout(page); await shot(page, `phone-${t}`); }
      await page.tap("#filters");
      assert.equal(await page.isVisible("#view"), false);
    });
    await check("phone: a station on the map, then its ticket", async () => {
      await page.tap('#tabs [data-tab="map"]');
      await page.waitForTimeout(300);
      const b = await page.locator("#mini").boundingBox();
      let hit = "";
      for (let y = 20; y < b.height && !hit; y += 14) for (let x = 20; x < b.width && !hit; x += 14) {
        if (!(await page.isVisible("#mini"))) hit = await text(page, "#card");
        else await page.touchscreen.tap(b.x + x, b.y + y);
      }
      assert.match(await text(page, "#card"), /Next trains|Not open yet|Ticket from here/);
      await layout(page);
      await shot(page, "phone-station");
      const from = page.locator('#card [data-act="from"]');
      if (await from.count()) { await from.tap(); assert.ok(await page.isVisible("#ticket")); await page.tap("#ticket-close"); }
    });
    await check("phone: one finger moves, two fingers zoom", async () => {
      await page.evaluate(() => { document.body.dataset.tab = "none"; window.__metro.select(null); });
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
      await page.waitForTimeout(3000);
      const a = await cam(page);
      await touch("touchStart", [[200, 400]]);
      for (let i = 1; i <= 8; i++) await touch("touchMove", [[200 - i * 10, 400 + i * 6]]);
      await touch("touchEnd", []);
      await page.waitForTimeout(600);
      const b = await cam(page);
      assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > a.range * 0.02, "moved");
      await touch("touchStart", [[180, 400], [210, 400]]);
      for (let i = 1; i <= 10; i++) await touch("touchMove", [[180 - i * 10, 400], [210 + i * 10, 400]]);
      await touch("touchEnd", []);
      await page.waitForTimeout(600);
      const c = await cam(page);
      assert.ok(c.range < b.range * 0.7, `pinch zooms in (${b.range.toFixed(0)} to ${c.range.toFixed(0)})`);
      assert.equal(await page.isVisible("#card"), false);
    });
    await check("phone: no page errors", () => assert.deepEqual(page.errors, []));
    await page.close();
    for (const [name, w, h] of [["small phone", 320, 568], ["phone on its side", 844, 390], ["tablet", 768, 1024]]) {
      page = await open("t=02:00&q=low", { ...PHONE, viewport: { width: w, height: h } });
      await check(`${name} ${w}x${h}: closed banner, every tab and a card fit`, async () => {
        const slug = name.replaceAll(" ", "-");
        const bad = [];
        const look = (what) => layout(page).catch((e) => bad.push(`${what}: ${e.message.match(/'[^']+'/g)?.join(" ")}`));
        await shot(page, `${slug}-closed`);
        await look("closed");
        // The narrowest phones have no room for "Live map".
        for (const t of ["ticket", "next", "track", ...(w > 360 ? ["map"] : []), "view"]) { if (t === "view" && w <= 360) await page.tap("#track-close"); await page.tap(`button[data-tab="${t}"]:visible`); await page.waitForTimeout(250); await shot(page, `${slug}-${t}`); await look(t); }
        await page.evaluate(() => window.__metro.select({ station: "alandur" }));
        await look("station");
        await page.tap('#card [data-act="close"]');
        await page.tap("#preview");
        await page.waitForTimeout(400);
        await page.evaluate(() => { const m = window.__metro; m.select({ train: m.trains.views.find((v) => v.state.running).state }); });
        await page.waitForTimeout(200);
        await shot(page, `${slug}-train`);
        await look("train");
        assert.deepEqual(bad, []);
      });
      await page.close();
    }
  },
};

groups.where = async () => {
  const place = (latitude, longitude) => ({ geolocation: { latitude, longitude }, permissions: ["geolocation"] });
  for (const [kind, base] of [["laptop", DESK], ["phone", PHONE]]) {
    await check(`${kind}: asks where you are, shows the nearest station`, async () => {
      const page = await open("ask&t=12:00&q=low", { ...base, ...place(13.0505, 80.2125) }); // beside Vadapalani
      assert.ok(await page.isVisible("#where"));
      await shot(page, `where-${kind}`);
      await page.click("#locate");
      await until(page, () => !document.querySelector("#where").open);
      const c = await text(page, "#card");
      assert.match(c, /Vadapalani[\s\S]*Nearest to you, about \d+ m away[\s\S]*Next trains/);
      assert.equal(await text(page, "#at"), "You are at Vadapalani Metro");
      await page.waitForTimeout(3300);
      await layout(page);
      await shot(page, `where-${kind}-found`);
      // The start is known now, so the ticket only asks where to.
      await page.click('button[data-tab="ticket"]:visible');
      assert.match(await text(page, "#known"), /From\s+Vadapalani/);
      assert.equal(await page.isVisible("#from"), false);
      await shot(page, `fare-${kind}-ask`);
      await page.selectOption("#to", "guindy");
      await page.click('#trip [type="submit"]');
      assert.match(await text(page, "#fare"), /Go to Platform 1[\s\S]*Change at Alandur\s+Get off on Platform 3\. Go to Platform 2 on the lower level\./);
      await layout(page);
      await shot(page, `fare-${kind}-ticket`);
      await page.click('[data-trip="new"]');
      await page.click("#change-from");
      assert.ok(await page.isVisible("#from"));
      await page.click("#ticket-close");
      assert.match(await text(page, "#card"), /Vadapalani/);
      assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length + document.cookie.length), 0);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
  await check("choose a station from the list", async () => {
    const page = await open("ask&t=12:00&q=low", PHONE);
    await page.selectOption("#here", "koyambedu");
    await page.click("#pick button");
    assert.match(await text(page, "#card"), /Koyambedu[\s\S]*Next trains/);
    assert.doesNotMatch(await text(page, "#card"), /Nearest to you/);
    await page.close();
  });
  for (const [kind, base, extra] of [["laptop", DESK, ""], ["phone", PHONE, ""], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }, ""], ["small phone in Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "&lang=ta"], ["small laptop", { viewport: { width: 1024, height: 768 } }, ""]])
    await check(`${kind}: the top says which station you are at, and can be changed`, async () => {
      const page = await open(`ask&t=02:00&view=simple${extra}`, base);
      const slug = kind.replaceAll(" ", "-");
      assert.equal(await page.isVisible("#at"), false);
      const go = async (id) => { await page.selectOption("#here", id); await page.click("#pick button"); await page.waitForTimeout(500); };
      await go("chennai-international-airport");
      await layout(page);
      if (kind === "phone on its side") await page.click("#card .close");
      assert.ok(await page.isVisible("#at"));
      await layout(page);
      await page.click("#at");
      assert.equal(await page.inputValue("#here"), "chennai-international-airport");
      await go("alandur");
      await layout(page);
      await shot(page, `at-${slug}-card`);
      await page.click("#card .close");
      if (!extra) assert.equal(await text(page, "#at"), "You are at Alandur Metro");
      await layout(page);
      await shot(page, `at-${slug}`);
      // It is where every trip starts: the ticket, the next trains and door to door.
      await page.click('button[data-tab="ticket"]:visible');
      assert.equal(await page.inputValue("#from"), "alandur");
      await page.selectOption("#to", "guindy"); await page.click('#trip [type="submit"]');
      await page.click('[data-trip="back"]'); await page.click('[data-trip="new"]');
      assert.equal(await page.inputValue("#from"), "alandur", "a new trip starts here again");
      await page.click("#ticket-close"); await page.click('button[data-tab="plan"]:visible'); await page.waitForSelector("#door-from");
      const place = await page.inputValue("#door-from");
      assert.equal(place, extra ? "ஆலந்தூர்" : "Alandur");
      await page.click("#plan-close");
      await page.click('button[data-tab="next"]:visible');
      assert.equal(await page.inputValue("#next-at"), "alandur");
      await page.click("#next-close");
      await page.click("#at"); await go("nandanam");
      assert.equal(await page.evaluate(() => document.querySelector("#door-from").value), extra ? "நந்தனம்" : "Nandanam");
      await layout(page); await shot(page, `at-${slug}-inside`);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  await check("skip, Escape, and links to a station don't ask", async () => {
    let page = await open("ask&t=12:00&q=low", DESK);
    await page.click("#skip");
    assert.equal(await page.isVisible("#where"), false);
    assert.equal(await page.isVisible("#card"), false);
    await page.close();
    page = await open("ask&t=12:00&q=low", DESK);
    await page.keyboard.press("Escape");
    assert.equal(await page.isVisible("#where"), false);
    await page.close();
    page = await open("ask&at=alandur&q=low", DESK);
    assert.equal(await page.isVisible("#where"), false);
    await page.close();
  });
  await check("location refused", async () => {
    const page = await open("ask&t=12:00&q=low", PHONE, (p) => p.addInitScript(() => { navigator.geolocation.getCurrentPosition = (_ok, no) => setTimeout(() => no({ code: 1, PERMISSION_DENIED: 1 }), 50); }));
    await page.click("#locate");
    await until(page, () => /turned off/.test(document.querySelector("#where-say").textContent));
    await shot(page, "where-refused");
    await page.click("#pick button");
    assert.ok(await page.isVisible("#card"));
    await page.close();
  });
  await check("someone outside Chennai", async () => {
    const page = await open("ask&t=12:00&q=low", { ...DESK, ...place(28.61, 77.2) });
    await page.click("#locate");
    await until(page, () => /far from Chennai/.test(document.querySelector("#where-say").textContent));
    await page.close();
  });
  await check("question fits a small phone and one on its side", async () => {
    for (const [w, h] of [[320, 568], [844, 390]]) {
      const page = await open("ask&t=02:00&q=low", { ...PHONE, viewport: { width: w, height: h } });
      const b = await page.locator("#where").boundingBox();
      assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= w && b.y + b.height <= h);
      await page.click("#skip");
      await page.close();
    }
  });
};
groups.limits = async () => {
  for (const [kind, options, top, at] of [["laptop", DESK, 83_000, "nandanam"], ["phone", PHONE, 130_000, "alandur"]]) {
    const page = await open(`at=${at}&t=12:00&q=low`, options);
    await check(`${kind}: the view can't go under the ground, too high or off the map`, async () => {
      const w = options.viewport.width / 2;
      let low = Infinity, high = 0, out = 0;
      const look = async () => {
        const r = await page.evaluate(() => { const { view } = window.__metro; const t = view.target; return [view.camera.position.y, t.x, t.z, t.y]; });
        low = Math.min(low, r[0]); high = Math.max(high, r[0]);
        out = Math.max(out, Math.abs(r[1]), Math.abs(r[2]));
      };
      const drag = async (dy, dx, button) => {
        await page.mouse.move(w, 420); await page.mouse.down({ button });
        for (let i = 1; i <= 5; i++) { await page.mouse.move(w + (dx * i) / 5, 420 + (dy * i) / 5); await look(); }
        await page.mouse.up({ button }); await page.waitForTimeout(60); await look();
      };
      const wheel = async (n, d) => { await page.mouse.move(w, 420); for (let i = 0; i < n; i++) await page.mouse.wheel(0, d); await page.waitForTimeout(700); await look(); };
      for (let i = 0; i < 4; i++) await drag(-300, 0, "right");
      await wheel(50, -600);
      for (let i = 0; i < 4; i++) await drag(-300, 60, "right");
      for (let i = 0; i < 3; i++) await drag(300, 0, "left");
      await shot(page, `lowest-${kind}`);
      await wheel(140, 600);
      for (let i = 0; i < 4; i++) await drag(-300, 0, "right");
      await shot(page, `highest-${kind}`);
      for (let i = 0; i < 6; i++) await drag(330, 100, "left");
      for (let i = 0; i < 8; i++) await drag(-330, -100, "left");
      await page.waitForTimeout(900); await look();
      await shot(page, `edge-${kind}`);
      assert.ok(low >= 3.99, `lowest ${low}`);
      assert.ok(high <= top + 200, `highest ${high}`);
      assert.ok(out < 62_000, `off the map by ${out}`);
      const scrolled = await page.evaluate(() => [scrollX, scrollY, document.body.scrollTop]);
      assert.deepEqual(scrolled, [0, 0, 0]);
      return `height ${low.toFixed(0)} m to ${(high / 1000).toFixed(0)} km`;
    });
    await check(`${kind}: no page errors`, () => assert.deepEqual(page.errors, []));
    await page.close();
  }
};

groups.under = async () => {
  const SCREENS = [["laptop", DESK], ["phone", PHONE], ["small phone", { ...PHONE, viewport: { width: 320, height: 568 } }], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }]];
  await Promise.all(SCREENS.map(async ([kind, options]) => {
    const page = await open("t=12:00&q=low", options);
    const slug = kind.replaceAll(" ", "-");
    const go = async (id) => { await page.evaluate((id) => window.__metro.select({ station: id }), id); await page.waitForTimeout(120); return page.isVisible("#inside"); };
    /** Every board and train row is clear of the panels and inside the screen. */
    const clear = async () => {
      const bad = await page.evaluate(() => {
        const panels = [...document.querySelectorAll(".glass, #open button, #inside-acts button")].filter((e) => e.offsetWidth && getComputedStyle(e).visibility === "visible").map((e) => [e.id || e.textContent, e.getBoundingClientRect()]);
        const out = [];
        for (const e of document.querySelectorAll("#inside .board, #inside .platform, #inside .soft, #inside .sign")) {
          const r = e.getBoundingClientRect();
          for (const [n, p] of panels) if (r.left < p.right - 1 && p.left < r.right - 1 && r.top < p.bottom - 1 && p.top < r.bottom - 1) out.push(`${e.classList} under ${n}`);
          if (r.left < 0 || r.right > innerWidth || r.top < 0 || r.bottom > innerHeight) out.push(`${e.classList} off the screen`);
        }
        const words = [...document.querySelectorAll("#inside .start")], times = [...document.querySelectorAll("#inside .time")];
        for (const t of times) { const a = t.getBoundingClientRect(); if (a.width && words.some((w) => { const b = w.getBoundingClientRect(); return Math.abs(a.top - b.top) < 4 && b.right > a.left - 2; })) out.push(`${t.textContent} runs into its board`); }
        for (const r of document.querySelectorAll("#inside .board")) if (r.getBoundingClientRect().height < 14) out.push("board too small");
        return out;
      });
      assert.deepEqual(bad, []);
      await layout(page);
    };
    await check(`${kind}: opens in 3D; a train arrives, people get off and on, and it leaves`, async () => {
      assert.ok(await go("nandanam"));
      await page.waitForTimeout(500);
      await layout(page);
      assert.deepEqual(await page.$$eval("#platforms b, #platforms span", (all) => all.filter((e) => e.scrollWidth > e.clientWidth).map((e) => e.textContent)), [], "platform names are cut off");
      const now = () => page.evaluate(() => {
        const { hall, tables } = window.__metro;
        const count = (d) => hall.crowd.people.filter((p) => p.side === 0 && p.doing === d).length;
        const say = document.querySelector('#platforms [aria-pressed="true"] span').textContent;
        const s = window.__metro.tables.flatMap((t) => t.line.stations).find((s) => s.id === "nandanam");
        const t = tables.find((t) => t.line === s.line).trains.find((t) => t.running && t.dir === 1 && Math.abs(t.d - s.d) < 1);
        return { say, waiting: count("waiting"), boarding: count("boarding"), leaving: count("leaving"), door: t?.door ?? 0, z: hall.crowd.people.filter((p) => !p.hidden && Math.abs(p.z) < 3.6 && p.side === 0).length };
      });
      const seen = { said: [], off: 0, on: 0, before: 0, through: 0 };
      await page.evaluate(() => window.__metro.clock.setSpeed(10));
      const want = ["Train arriving", "Doors open", "Train leaving", "Next train in"];
      for (let i = 0; i < 900 && !(seen.said.length === 4 && seen.off); i++) {
        const n = await now();
        const w = want[seen.said.length];
        if (w && n.say.startsWith(w)) {
          seen.said.push(w);
          if (w.startsWith("Doors")) { await page.evaluate(() => window.__metro.clock.setSpeed(1)); await page.waitForTimeout(kind === "laptop" ? 7000 : 2500); await shot(page, `hall-${slug}`); await page.evaluate(() => window.__metro.clock.setSpeed(10)); }
        }
        if (seen.said.length < 2) seen.before = Math.max(seen.before, n.waiting);
        seen.off = Math.max(seen.off, n.leaving); seen.on = Math.max(seen.on, n.boarding);
        if (n.z && n.door < 0.3) seen.through++;
        await page.waitForTimeout(40);
      }
      assert.deepEqual(seen.said, want);
      assert.ok(seen.before > 8 && seen.off > 8 && seen.on > 8, JSON.stringify(seen));
      assert.equal(seen.through, 0, "nobody walks through closed doors");
      return `${seen.before} waiting, ${seen.on} got on, ${seen.off} got off`;
    });
    await check(`${kind}: look around inside, change platform, and stay in the hall`, async () => {
      const eye = () => page.evaluate(() => { const { hall } = window.__metro; const s = window.__metro.tables.flatMap((t) => t.line.stations).find((s) => s.id === "nandanam"); const p = hall.camera.position; return { x: p.x, y: p.y - s.rail, z: p.z, far: Math.hypot(p.x - s.x, p.z - s.z) }; });
      const a = await eye();
      const [x, y] = await page.evaluate(() => { const l = document.querySelector("#platforms").getBoundingClientRect(), t = document.querySelector("#back").getBoundingClientRect(); return [(l.left + l.right) / 2, (t.bottom + l.top) / 2]; });
      for (let k = 0; k < 6; k++) { await page.mouse.move(x, y); await page.mouse.down(); for (let i = 1; i <= 5; i++) await page.mouse.move(x + i * 24, y + (k % 2 ? 1 : -1) * i * 20); await page.mouse.up(); await page.waitForTimeout(80); }
      for (let i = 0; i < 15; i++) await page.mouse.wheel(0, 400);
      await page.waitForTimeout(700);
      const b = await eye();
      assert.ok(Math.hypot(a.x - b.x, a.z - b.z) > 2, "the view moved");
      assert.ok(b.y > 1.5 && b.y < 7 && b.far < 60, `left the hall: ${JSON.stringify(b)}`);
      await page.click('#platforms [data-dir="-1"]');
      await page.waitForTimeout(1800);
      assert.equal(await page.getAttribute('#platforms [data-dir="-1"]', "aria-pressed"), "true");
      await shot(page, `hall-other-${slug}`);
      await page.click("#flat");
      assert.ok(await page.isVisible("#inside svg"));
      await page.evaluate(() => window.__metro.clock.setSpeed(1));
    });
    await check(`${kind}: flat view shows a station cut open, trains arrive, open their doors and leave`, async () => {
      assert.ok(await go("nandanam"));
      assert.match(await page.textContent("#inside svg"), /to Airport[\s\S]*to Wimco Nagar Depot[\s\S]*not the exact layout/i);
      await clear();
      await page.evaluate(() => window.__metro.clock.setSpeed(10));
      const seen = {};
      const done = () => Object.values(seen).filter((s) => s.doors && Math.abs(s.xs.at(-1) - s.xs[0]) > 5 && s.left);
      for (let i = 0; i < 480 && done().length < 2; i++) {
        const now = await page.evaluate(() => [...document.querySelectorAll("#inside .trains > g")].map((g) => {
          const [, x, y, dir] = g.getAttribute("transform").match(/translate\((\S+) (\S+)\) scale\((-?1) 1\)/).map(Number);
          const p = document.querySelector(`#inside .platform[data-row="${g.parentElement.dataset.row}"]`).getBoundingClientRect();
          return { id: g.dataset.id, x, dir, off: x - (p.left + p.right) / 2, above: p.top - y, open: Number(g.style.getPropertyValue("--open")) };
        }));
        for (const t of now) {
          const s = (seen[`${t.id} ${t.dir}`] ??= { xs: [], dir: t.dir, doors: false });
          s.xs.push(t.x);
          assert.ok(Math.abs(t.above) < 4, "stands on its own platform's track");
          if (t.open > 0.9) { if (!Object.values(seen).some((o) => o.doors)) await shot(page, `inside-${slug}`); s.doors = true; assert.ok(Math.abs(t.off) < 3, `doors open ${t.off} px from the middle`); }
          else if (s.doors && t.off * t.dir > 20) s.left = true;
        }
        await page.waitForTimeout(100);
      }
      assert.ok(done().length >= 2, "two trains came and left");
      for (const s of done()) assert.ok(s.xs.every((x, i) => !i || (x - s.xs[i - 1]) * s.dir > -0.2), "always moves forward");
      return `${done().length} trains, ${new Set(done().map((s) => s.dir)).size} directions`;
    });
    await check(`${kind}: Central shows both lines`, async () => {
      assert.ok(await go("central"));
      await page.waitForTimeout(300);
      assert.match(await page.textContent("#inside svg"), /Platform 5 to Airport[\s\S]*Platform 6 to Wimco Nagar Depot[\s\S]*To St. Thomas Mount[\s\S]*Trains end here/);
      await shot(page, `inside-central-${slug}`);
      await clear();
    });
    await check(`${kind}: back to the city, in again, and out by closing the card`, async () => {
      await page.click("#back");
      assert.equal(await page.isVisible("#inside"), false);
      assert.match(await text(page, "#card"), /Central[\s\S]*Next trains/);
      const drawn = () => page.evaluate(() => window.__metro.renderer.info.render.frame);
      const was = await drawn(); await page.waitForTimeout(300);
      assert.ok((await drawn()) > was, "the city is drawn again");
      await page.click('#card [data-act="inside"]');
      assert.ok(await page.isVisible("#inside"));
      await page.waitForTimeout(200);
      const held = await drawn(); await page.waitForTimeout(300);
      assert.equal(await drawn(), held, "the hidden city is not drawn");
      await page.click("#flat");
      await page.waitForTimeout(600);
      assert.equal(await page.locator("#platforms button").count(), 4);
      await layout(page);
      await page.click('#platforms [data-line="green"][data-dir="-1"]');
      await page.waitForTimeout(700);
      await shot(page, `hall-central-${slug}`);
      await page.click('#card [data-act="to"]');
      assert.equal(await page.inputValue("#to"), "central");
      await page.click("#ticket-close");
      await page.click('#card [data-act="close"]');
      assert.equal(await page.isVisible("#inside"), false);
    });
    if (kind === "laptop") await check("only the underground stations open this view", async () => {
      const ids = await page.evaluate(() => window.__metro.tables.flatMap((t) => t.line.stations.map((s) => [s.id, s.underground && s.stop])));
      const wrong = [];
      for (const [id, below] of ids) { if ((await go(id)) !== below) wrong.push(id); if (below) await layout(page); }
      assert.deepEqual(wrong, []);
      await page.click("#whole");
      assert.equal(await page.isVisible("#inside"), false);
      return `${new Set(ids.filter(([, b]) => b).map(([id]) => id)).size} stations`;
    });
    await check(`${kind}: no page errors`, () => assert.deepEqual(page.errors, []));
    await page.close();
  }));
};
groups.zoom = async () => {
  const scale = (page) => page.evaluate(() => visualViewport.scale);
  const range = (page) => page.evaluate(() => window.__metro.env.range);
  const places = [["the city", 700, 450], ["the header", 150, 60], ["the map", 1300, 760], ["a button", 80, 180]];
  await check("trackpad pinch zooms the city, never the page", async () => {
    const page = await open("t=12:00&q=low", DESK);
    const cdp = await page.context().newCDPSession(page);
    const was = await range(page);
    for (const [name, x, y] of places) {
      await cdp.send("Input.synthesizePinchGesture", { x, y, scaleFactor: 1.6, relativeSpeed: 800, gestureSourceType: "mouse" });
      await page.waitForTimeout(500);
      assert.equal(await scale(page), 1, `the page grew over ${name}`);
    }
    assert.ok((await range(page)) < was * 0.8, "the city came closer");
    await layout(page);
    await page.close();
  });
  await check("touch pinch on a panel does not magnify the page", async () => {
    const page = await open("t=12:00", PHONE);
    await page.tap('button[data-tab="ticket"]:visible');
    const cdp = await page.context().newCDPSession(page);
    const y = await page.evaluate(() => document.querySelector("#ticket").getBoundingClientRect().top + 60);
    await cdp.send("Input.synthesizePinchGesture", { x: 190, y, scaleFactor: 2, relativeSpeed: 800, gestureSourceType: "touch" });
    await page.waitForTimeout(500);
    assert.equal(await scale(page), 1);
    await layout(page);
    await page.close();
  });
  await check("panels stay whole on a page that is already magnified", async () => {
    const page = await open("t=12:00&q=low", DESK);
    const cdp = await page.context().newCDPSession(page);
    for (const k of [1.07, 1.6, 1]) {
      await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: k });
      for (const id of ["koyambedu", "thirumangalam"]) {
        await page.evaluate((id) => window.__metro.select({ station: id }), id);
        await page.waitForTimeout(700);
        const out = await page.evaluate(() => {
          const v = visualViewport;
          const r = [...document.querySelectorAll(".glass, #open button, #inside button")].map((e) => [e.id || e.textContent, e.getBoundingClientRect()]).filter(([, r]) => r.width);
          const cut = r.filter(([, r]) => r.left < v.offsetLeft - 1 || r.top < v.offsetTop - 1 || r.right > v.offsetLeft + v.width + 1 || r.bottom > v.offsetTop + v.height + 1).map(([n]) => n);
          const [card, back] = ["#card", "#back"].map((q) => document.querySelector(q).getBoundingClientRect());
          if (back.width && back.right > card.left) cut.push("back button is covered");
          return cut;
        });
        assert.deepEqual(out, [], `magnified ${k}, ${id}`);
      }
      await page.mouse.click(700, 300);
      await page.evaluate(() => window.__metro.select(null));
    }
    await page.close();
  });
  // Safari's engine, which sends pinches as gesture events of its own.
  const safari = await webkit.launch({ executablePath: process.env.WEBKIT }); // WEBKIT: use a copy that is already installed
  await check("Safari: pinch zooms the city, never the page", async () => {
    const page = await open("t=12:00&q=low", DESK, null, safari);
    const was = await range(page);
    const left = await page.evaluate(() => {
      const out = [];
      for (const [x, y] of [[700, 450], [150, 60], [1300, 760]]) for (const [type, by] of [["gesturestart", 1], ["gesturechange", 1.3], ["gesturechange", 1.7], ["gestureend", 1.7]]) {
        const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
        Object.defineProperty(e, "scale", { value: by });
        document.elementFromPoint(x, y).dispatchEvent(e);
        if (!e.defaultPrevented) out.push(`${type} at ${x}`);
      }
      return out;
    });
    assert.deepEqual(left, [], "Safari would magnify the page");
    await page.waitForTimeout(800);
    const now = await range(page);
    assert.ok(now < was * 0.75 && now > was * 0.45, `${was.toFixed(0)} to ${now.toFixed(0)} m`);
    await layout(page);
    await shot(page, "safari");
    assert.deepEqual(page.errors, []);
    await page.close();
  });
  // Browser zoom gives the page fewer, larger pixels.
  for (const [name, engine] of [["Chrome", browser], ["Safari", safari]])
    await check(`${name}: panels stay whole at browser zoom 100 to 250%, at two window sizes`, async () => {
      const page = await open("t=12:00&q=low", DESK, null, engine);
      const bad = [];
      for (const [w, h] of [[1440, 900], [1728, 1000]]) for (const z of [1, 1.25, 1.5, 1.75, 2, 2.5]) {
        await page.setViewportSize({ width: Math.round(w / z), height: Math.round(h / z) });
        const look = (what) => layout(page).catch((e) => bad.push(`${w}x${h} at ${z * 100}%, ${what}: ${e.message.match(/'[^']+'/g)?.join(" ")}`));
        await page.evaluate(() => window.__metro.select({ station: "koyambedu" }));
        await page.waitForTimeout(350);
        await look("station");
        await page.click('button[data-tab="ticket"]:visible');
        await page.waitForTimeout(100);
        await look("ticket");
        await page.click("#ticket-close");
        await page.click("#filters");
        await page.waitForTimeout(100);
        await look("filters");
        await page.click("#filters");
        await page.evaluate(() => window.__metro.select(null));
      }
      assert.deepEqual(bad, []);
      await page.close();
    });
  await safari.close();
};

groups.next = async () => {
  const cells = (page, box) => page.$$eval(`${box} .next > li`, (rows) => rows.map((r) => ({ to: r.querySelector("p").innerText.replace(/\s+/g, " ").trim(), at: [...r.querySelectorAll("ol li")].map((c) => c.innerText.replace(/\s+/g, " ")) })));
  const pick = async (page, id) => { if (!(await page.isVisible("#next"))) await page.click('button[data-tab="next"]:visible'); await page.selectOption("#next-at", id); await page.waitForTimeout(500); };
  for (const [kind, base] of [["laptop", DESK], ["small phone", { ...PHONE, viewport: { width: 320, height: 568 } }], ["phone", PHONE], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }]]) {
    const slug = kind.replaceAll(" ", "-");
    await check(`${kind}: next five trains at Mullaithottam, at a line change and at a last stop`, async () => {
      const page = await open("t=12:00&q=low", base);
      await page.click('button[data-tab="next"]:visible');
      await page.waitForTimeout(300);
      assert.equal(await page.inputValue("#next-at"), "");
      await pick(page, "mullaithottam");
      let rows = await cells(page, "#next");
      assert.equal(rows.length, 2);
      for (const r of rows) { assert.equal(r.at.length, 5); for (const c of r.at) assert.match(c, /^(now|\d+ min) \d+:\d\d (AM|PM)$/); }
      assert.match(await text(page, "#next"), /Timetable estimate/);
      await layout(page);
      await shot(page, `next-${slug}`);
      const wide = await page.$$eval("#next ol li", (all) => all.filter((e) => e.scrollWidth > e.clientWidth + 1).length);
      assert.equal(wide, 0, "times fit their boxes");
      await pick(page, "alandur");
      assert.equal((await cells(page, "#next")).length, 4);
      await shot(page, `next-${slug}-alandur`);
      await layout(page);
      await pick(page, "poonamallee-bypass");
      assert.equal((await cells(page, "#next")).length, 1);
      await page.click("#next-close");
      assert.equal(await page.isVisible("#next"), false);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
    await check(`${kind}: tapping Mullaithottam shows the same five, and the button starts there`, async () => {
      const page = await open("t=12:00&q=low", base);
      await page.evaluate(() => window.__metro.select({ station: "mullaithottam" }));
      await page.waitForTimeout(400);
      const card = await cells(page, "#card");
      assert.deepEqual(card.map((r) => r.at.length), [5, 5]);
      await layout(page);
      await shot(page, `next-${slug}-card`);
      await page.click('button[data-tab="next"]:visible');
      await page.waitForTimeout(400);
      assert.equal(await page.inputValue("#next-at"), "mullaithottam");
      assert.deepEqual((await cells(page, "#next")).map((r) => r.to), card.map((r) => r.to));
      await page.close();
    });
    await check(`${kind}: from inside an underground station`, async () => {
      const page = await open("t=12:00&q=low", base);
      await page.evaluate(() => window.__metro.select({ station: "nandanam" }));
      await page.waitForTimeout(600);
      await page.click('button[data-tab="next"]:visible, [data-act="trains"]:visible');
      await page.waitForTimeout(400);
      assert.equal(await page.inputValue("#next-at"), "nandanam");
      assert.deepEqual((await cells(page, "#next")).map((r) => r.at.length), [5, 5]);
      await layout(page);
      await shot(page, `next-${slug}-inside`);
      await page.close();
    });
  }
  for (const [t, name, want] of [["20:30", "late", /Last trains tonight/], ["02:00", "closed", /No trains now[\s\S]*First trains[\s\S]*7:\d\d AM/], ["23:58", "midnight", /7:\d\d AM/]])
    await check(`next trains at ${t}`, async () => {
      const page = await open(`t=${t}&q=low`, DESK);
      await pick(page, "mullaithottam");
      assert.match(await text(page, "#next"), want);
      await shot(page, `next-${name}`);
      await layout(page);
      await page.close();
    });
  for (const [kind, base] of [["laptop", DESK], ["small phone", { ...PHONE, viewport: { width: 320, height: 568 } }], ["phone", PHONE], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }]]) {
    const slug = kind.replaceAll(" ", "-");
    await check(`${kind}: every train from Poonamallee to Vadapalani between 8 and 9 AM, with its stops`, async () => {
      const page = await open("t=08:20&q=low", base);
      await pick(page, "poonamallee-bypass");
      await page.selectOption("#next-to", "vadapalani");
      await page.waitForTimeout(400);
      await page.selectOption("#next-when", "8");
      await page.waitForTimeout(400);
      const trips = await page.$$eval("#next summary", (all) => all.map((e) => e.innerText.replace(/\s+/g, " ")));
      assert.ok(trips.length === 6, trips.join(" | "));
      for (const t of trips) assert.match(t, /^8:\d\d AM to [89]:\d\d AM \d+ min/);
      await layout(page);
      await shot(page, `trip-${slug}`);
      // One that left before 8:20 is on its way, so it can be tracked.
      await page.click("#next summary >> nth=1");
      await page.waitForTimeout(700);
      const stops = await text(page, "#next details[open] .stops");
      assert.match(stops, /Poonamallee Bypass[\s\S]*Mullaithottam[\s\S]*Alapakkam\s+Doesn't stop[\s\S]*Vadapalani\s+\d/);
      assert.ok(await page.isVisible("#next details[open] .stops"), "stays open while the clock runs");
      await shot(page, `trip-${slug}-stops`);
      await page.click("#next details[open] [data-train]");
      await page.waitForTimeout(500);
      assert.match(await text(page, "#card"), /Poonamallee Bypass to Vadapalani/);
      assert.notEqual((await cam(page)).mode, "free");
      await layout(page);
      await page.close();
    });
    await check(`${kind}: a trip with a change of line`, async () => {
      const page = await open("t=18:00&q=low", base);
      await pick(page, "mullaithottam");
      await page.selectOption("#next-to", "nandanam");
      await page.waitForTimeout(400);
      await page.click("#next summary >> nth=0");
      await page.waitForTimeout(300);
      assert.match(await text(page, "#next details[open]"), /2 changes[\s\S]*Yellow Line to[\s\S]*Change to the Green Line to[\s\S]*Change to the Blue Line to[\s\S]*Nandanam/);
      await shot(page, `trip-${slug}-change`);
      await page.selectOption("#next-to", "mullaithottam");
      await page.waitForTimeout(400);
      assert.match(await text(page, "#next"), /two different stations/);
      await page.close();
    });
    await check(`${kind}: track a train picked from the list`, async () => {
      const page = await open("t=12:00&q=low", base);
      await page.click('button[data-tab="track"]:visible');
      await page.waitForTimeout(400);
      assert.equal(await page.locator("#track-list [data-train]").count(), await page.evaluate(() => window.__metro.tables.flatMap((t) => t.trains).filter((t) => t.running).length));
      await layout(page);
      await shot(page, `track-${slug}`);
      await page.selectOption("#track-way", "yellow1");
      await page.waitForTimeout(400);
      const names = await text(page, "#track-list");
      assert.match(names, /Yellow Line to/);
      assert.doesNotMatch(names, /Blue Line/);
      await page.click("#track-list [data-train] >> nth=0");
      await page.waitForTimeout(900);
      if (!(await page.isVisible("#card .run .stops"))) await page.click("#card .run summary");
      await page.waitForTimeout(2500);
      const list = await text(page, "#card .run .stops");
      assert.match(list, /Doesn't stop/);
      assert.match(list, /(Here now|min)\s+12:\d\d PM/);
      const seen = await page.evaluate(() => { const l = document.querySelector("#card .run .stops").getBoundingClientRect(), r = document.querySelector("#card :is(.here, .soon)").getBoundingClientRect(); return r.top >= l.top - 1 && r.bottom <= l.bottom + 1; });
      assert.ok(seen, "the current stop is in view");
      await layout(page);
      await shot(page, `track-${slug}-card`);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
  await check("trips: no train in the hour gives the next one", async () => {
    const page = await open("t=02:00&q=low", DESK);
    await pick(page, "mullaithottam");
    await page.selectOption("#next-to", "vadapalani");
    await page.waitForTimeout(400);
    assert.match(await text(page, "#next"), /No trains in this hour[\s\S]*7:\d\d AM/);
    await page.close();
  });
  await check("next trains: a stop with no service can't be chosen, and says so when tapped", async () => {
    const page = await open("t=12:00&q=low", DESK);
    assert.ok(await page.$eval('#next-at option[value="alapakkam"]', (o) => o.disabled));
    await page.evaluate(() => window.__metro.select({ station: "alapakkam" }));
    await page.waitForTimeout(400);
    assert.match(await text(page, "#card"), /Not open yet/);
    await page.close();
  });
};

groups.simple = async () => {
  const SMALL = { ...PHONE, viewport: { width: 320, height: 568 } };
  for (const [kind, base] of [["laptop", DESK], ["phone", PHONE], ["small phone", SMALL], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }]]) {
    const slug = kind.replaceAll(" ", "-");
    await check(`simple map, ${kind}: fares, next trains, tracking and stations work without 3D`, async () => {
      const page = await open("t=12:00&view=simple", base);
      const wants = [];
      page.on("request", (r) => /scene|city|bake/.test(r.url()) && wants.push(r.url()));
      assert.equal(await page.isVisible("#scene.ready"), false);
      await page.waitForTimeout(500);
      await layout(page);
      await shot(page, `simple-${slug}`);
      await page.click('button[data-tab="next"]:visible');
      await page.selectOption("#next-at", "mullaithottam");
      await page.waitForTimeout(400);
      assert.equal(await page.locator("#next .next ol li").count(), 10);
      await page.click("#next-close");
      await page.click('button[data-tab="ticket"]:visible');
      await page.selectOption("#from", "vadapalani"); await page.selectOption("#to", "alandur"); await page.click('#trip [type="submit"]');
      assert.match(await text(page, "#fare"), /₹30/);
      await page.click("#ticket-close");
      await page.click('button[data-tab="track"]:visible');
      await page.waitForTimeout(300);
      await page.click("#track-list [data-train] >> nth=0");
      await page.waitForTimeout(1500);
      assert.match(await text(page, "#card"), /Stop following/);
      await layout(page);
      await shot(page, `simple-${slug}-train`);
      await page.evaluate(() => window.__metro.select({ station: "nandanam" }));
      await page.waitForTimeout(600);
      assert.ok(await page.isVisible("#inside svg"), "an underground station opens as a drawing");
      await layout(page);
      await shot(page, `simple-${slug}-station`);
      assert.deepEqual(wants, []);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
  await check("simple map: tap a station, drag, and wheel or pinch to zoom", async () => {
    const page = await open("t=12:00&view=simple", DESK);
    await page.waitForTimeout(500);
    const [x, y] = await page.evaluate(() => { const { map, tables } = window.__metro; const s = tables[0].line.stations.find((s) => s.id === "guindy"); return map.at(s.x, s.z); });
    await page.mouse.click(x, y);
    await page.waitForTimeout(400);
    assert.match(await text(page, "#card"), /Guindy[\s\S]*Next trains/);
    const was = await page.evaluate(() => { const { x, z, k } = window.__metro.map; return { x, z, k }; });
    await page.mouse.move(700, 500); await page.mouse.wheel(0, -400); await page.waitForTimeout(200);
    await page.mouse.down(); await page.mouse.move(800, 560, { steps: 5 }); await page.mouse.up();
    const now = await page.evaluate(() => { const { x, z, k } = window.__metro.map; return { x, z, k }; });
    assert.ok(now.k > was.k * 1.4 && now.x !== was.x);
    await page.close();
  });
  await check("no WebGL: the simple map opens and says why", async () => {
    const page = await PAGE_NO_GL();
    await page.waitForTimeout(800);
    assert.match(await text(page, "#chip"), /can't show the 3D city/);
    await layout(page);
    await shot(page, "simple-no-webgl");
    await page.close();
  });
  await check("3D taken away by the phone: carries on with the simple map", async () => {
    const page = await open("t=12:00&q=lite", PHONE);
    await page.evaluate(() => window.__metro.renderer.getContext().getExtension("WEBGL_lose_context").loseContext());
    await page.waitForTimeout(800);
    assert.match(await text(page, "#chip"), /simple map/);
    assert.equal(await page.isVisible("#scene.ready"), false);
    const t = await text(page, "#clock"); assert.match(t, /12:0/);
    await page.close();
  });
};
const PAGE_NO_GL = () => open("view=&t=12:00", PHONE, (page) => page.addInitScript(() => { const real = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, ...a) { return /webgl/.test(kind) ? null : real.call(this, kind, ...a); }; }));

groups.future = async () => {
  for (const [kind, base, view] of [["laptop", DESK, ""], ["phone", PHONE, ""], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }, ""], ["small phone, simple map", { ...PHONE, viewport: { width: 320, height: 568 } }, "&view=simple"]]) {
    await check(`future metro, ${kind}: slide through the dates, then back to today's trains`, async () => {
      const page = await open(`t=12:00${view}`, base);
      const slug = kind.replace(/\W+/g, "-");
      const wants = [];
      page.on("request", (r) => wants.push(r.url()));
      const before = await text(page, "#count");
      await page.click('button[data-tab="future"]:visible');
      await until(page, () => !document.querySelector("#year").disabled);
      assert.match(await text(page, "#future"), /Today[\s\S]*Not open yet[\s\S]*Every date is a reported target/);
      await page.waitForTimeout(3500);
      await layout(page);
      const slider = page.locator("#year");
      const seen = [];
      for (let i = 1; i <= 4; i++) {
        await slider.focus(); await page.keyboard.press("ArrowRight");
        assert.match(await text(page, "#future-when"), /\(expected\)$/);
        seen.push(Number((await text(page, "#future-sum")).match(/^(\d+) new stations/)[1]));
      }
      assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
      assert.equal(seen[3], 89);
      await page.waitForTimeout(2600);
      await layout(page);
      await shot(page, `future-${slug}`);
      // Never part of today's metro.
      assert.equal(await text(page, "#count"), before);
      assert.equal(await page.locator("#from option", { hasText: "Siruseri" }).count(), 0);
      await page.evaluate(() => window.__metro.tap("purple:siruseri-sipcot-ii"));
      assert.match(await text(page, "#future-at"), /Siruseri SIPCOT II[\s\S]*Not open yet[\s\S]*approximate/);
      await shot(page, `future-${slug}-station`);
      await page.click("#future-close");
      await page.waitForTimeout(400);
      assert.equal(await page.locator("#labels div:visible", { hasText: "Siruseri" }).count(), 0);
      assert.equal(wants.some((u) => /city-future/.test(u)), !view);
      await page.click('button[data-tab="next"]:visible');
      await page.selectOption("#next-at", "guindy");
      await page.waitForTimeout(400);
      assert.equal(await page.locator("#next .next ol li").count(), 10);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
  await check("future metro: nothing extra downloads until it is opened", async () => {
    const page = await open("t=12:00", PHONE, (p) => { p.wants = []; p.on("request", (r) => p.wants.push(r.url())); });
    await page.waitForTimeout(500);
    assert.deepEqual(page.wants.filter((u) => /future/.test(u)), []);
    await page.close();
  });
};

groups.tamil = async () => {
  await check("street map in Tamil on a narrow phone: whole menus, names beside their times, stations by their Tamil names", async () => {
    const page = await open("view=&t=8:30&lang=ta", { ...PHONE, viewport: { width: 360, height: 720 } });
    await until(page, () => window.__metro?.street?.getLayer("models"), null, { timeout: 40_000 });
    for (const mode of ["metro", "bus", "rail"]) {
      await page.click(`[data-mode="${mode}"]`);
      if (mode === "bus") await page.waitForSelector("#bus-no");
      else await until(page, () => document.querySelector("#ride dl"), null, { timeout: 20_000 });
      const bar = await page.evaluate(() => { const b = document.querySelector("#open"); return b.scrollWidth - b.clientWidth; });
      assert.ok(bar <= 0, `${mode}: ${bar} px of the menu cut off`);
      await layout(page);
    }
    await page.click("#ride-more");
    await page.waitForSelector("#about .stops li, #card .stops li");
    await layout(page);
    const names = await page.evaluate(() => [...document.querySelectorAll(".stops li span")].filter((e) => e.offsetWidth).map((e) => e.textContent));
    assert.ok(names.filter((n) => /[\u0B80-\u0BFF]/.test(n)).length > names.length * 0.7, names.join());
    await page.close();
  });
  /** A pretend speech engine that writes down what it is asked to say. */
  const speech = (langs) => (page) => page.addInitScript((langs) => {
    window.said = [];
    const voices = langs.map((lang) => ({ lang, name: lang, default: false, localService: true }));
    Object.defineProperty(window, "speechSynthesis", { value: { getVoices: () => voices, addEventListener() {}, cancel() {}, speak: (u) => window.said.push([u.lang, u.text]) } });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  }, langs);
  const LATIN = /[A-Za-z]{3,}/;
  for (const [kind, base] of [["laptop", DESK], ["phone", PHONE], ["small phone", { ...PHONE, viewport: { width: 320, height: 568 } }], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }]]) {
    await check(`Tamil, ${kind}: every panel is in Tamil and fits`, async () => {
      const page = await open("t=12:00&view=simple", base);
      const slug = kind.replaceAll(" ", "-");
      await page.click("#lang");
      await page.waitForTimeout(500);
      assert.equal(await page.evaluate(() => document.documentElement.lang), "ta");
      const bad = [];
      const see = async (name, sel, allow = /$^/) => {
        const words = (await page.locator(sel).allInnerTexts()).join("\n").split("\n").filter((l) => LATIN.test(l.replace(/Overture Maps|OpenStreetMap|ODbL|MIT|Chennai Metro 3D|CMRL|QR|ChennaiGTFS|Protomaps|Reclaim Chennai|MTC/g, "")) && !allow.test(l));
        if (words.length) bad.push(`${name}: ${words.slice(0, 4).join(" | ")}`);
        try { await layout(page); } catch (e) { bad.push(`${name}: ${e.message.replace(/\s+/g, " ").slice(0, 200)}`); }
        await shot(page, `ta-${slug}-${name}`);
      };
      await see("city", "#top"); await see("credits", "#credits");
      await page.click('button[data-tab="ticket"]:visible'); await see("ask", "#trip p, #trip label");
      await page.selectOption("#from", "vadapalani"); await page.selectOption("#to", "high-court"); await page.click('#trip [type="submit"]');
      assert.match(await text(page, "#fare"), /₹[\s\S]*ஆலந்தூர்|₹[\s\S]*மாற வேண்டிய இடம்/);
      await see("ticket", "#fare"); await page.click("#ticket-close");
      await page.click('button[data-tab="next"]:visible'); await page.selectOption("#next-at", "guindy"); await page.waitForTimeout(400); await see("next", "#next-list");
      await page.selectOption("#next-to", "egmore"); await page.waitForTimeout(400); await page.click("#next-list summary >> nth=0"); await see("journey", "#next-list"); await page.click("#next-close");
      await page.click('button[data-tab="track"]:visible'); await page.waitForTimeout(400); await see("track", "#track-list");
      await page.click("#track-list [data-train] >> nth=0"); await page.waitForTimeout(500); await see("train", "#card");
      await page.evaluate(() => window.__metro.select({ station: "alandur" })); await page.waitForTimeout(400); await see("station", "#card", /^Alandur$/);
      await page.evaluate(() => window.__metro.select({ station: "nandanam" })); await page.waitForTimeout(500); await see("inside", "#card", /^Nandanam$/);
      const clash = await page.evaluate(() => [...document.querySelectorAll("#inside [data-time]")].filter((t) => t.textContent && t.previousElementSibling.getBoundingClientRect().right > t.getBoundingClientRect().left).length);
      if (clash) bad.push("inside: the board's name runs into its times");
      assert.equal(LATIN.test(await page.evaluate(() => [...document.querySelectorAll("#inside svg text")].map((e) => e.textContent).join(" "))), false);
      await page.evaluate(() => window.__metro.select(null));
      await page.click('button[data-tab="future"]:visible'); await until(page, () => !document.querySelector("#year").disabled); await page.waitForTimeout(300);
      await see("future", "#future-sum, #future label, #future-when");
      await page.click("#future-close");
      if (kind !== "phone on its side") { await page.click("#filters"); await see("filters", "#view"); }
      assert.deepEqual(bad, []);
      await page.click("#lang"); await page.waitForTimeout(400);
      assert.match(await text(page, "#top"), /Chennai Metro 3D/);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
  await check("Tamil in 3D: names over the city, and the choice is remembered", async () => {
    const page = await open("t=12:00&q=low&lang=ta&at=guindy", DESK);
    await page.waitForTimeout(800);
    assert.match(await text(page, "#labels"), /கிண்டி/);
    await shot(page, "ta-3d");
    await page.evaluate(() => window.__metro.select({ station: "nandanam" })); await page.waitForTimeout(1500);
    await layout(page);
    await shot(page, "ta-3d-hall");
    // An ordinary visit: choose Tamil once, and it is still Tamil next time.
    const visit = () => page.goto(page.url().replace(/\?.*/, "?view=simple"));
    await visit(); await page.click("#skip"); await page.click("#lang"); await visit(); await page.waitForTimeout(400);
    assert.equal(await text(page, "h1"), "சென்னை மெட்ரோ 3D");
    await page.close();
  });
  await check("voice: silent until turned on, then says each next station and where to change", async () => {
    const page = await open("t=12:00&view=simple", DESK, speech(["en-IN", "ta-IN"]));
    const said = () => page.evaluate(() => window.said);
    const pick = (test) => page.evaluate((src) => { const f = new Function("t", `return ${src}`); const m = window.__metro; const t = m.tables.flatMap((x) => x.trains).find((x) => x.running && x.phase === "moving" && f(x)); if (!t) return null; m.select({ train: t }); document.querySelector('#card [data-act="follow"]')?.click(); return t.next.name; }, test);
    assert.ok(await pick("true")); await page.waitForTimeout(600);
    assert.deepEqual(await said(), []);
    await filters(page); await page.click("#voice"); await page.waitForTimeout(500);
    assert.match((await said())[0][1], /^Next station .+\.$/);
    await page.click('[data-speed="10"]');
    // Run on until some train is about to reach Alandur.
    await until(page, () => window.__metro.tables[0].trains.some((t) => t.running && t.phase === "moving" && t.next.id === "alandur"), null, { timeout: 60_000 });
    await pick('t.next.id === "alandur" && t.line.id === "blue"'); await page.waitForTimeout(500);
    assert.deepEqual((await said()).at(-1), ["en-IN", "Next station Alandur. Change here for the Green Line."]);
    await page.click("#lang"); await page.waitForTimeout(600);
    assert.equal((await said()).at(-1)[0], "ta-IN");
    assert.match((await said()).at(-1)[1], /^அடுத்த நிலையம் /);
    await page.click("#voice"); const n = (await said()).length; await page.waitForTimeout(4000);
    assert.equal((await said()).length, n, "quiet once turned off");
    await page.close();
  });
  await check("voice: no Tamil voice on the device, so it says so and speaks English", async () => {
    const page = await open("t=12:00&view=simple&lang=ta", PHONE, speech(["en-GB"]));
    await page.click("#filters");
    assert.match(await text(page, "#voice-say"), /தமிழ்க் குரல் இல்லை/);
    await page.click("#filters");
    await page.click('button[data-tab="ticket"]:visible'); await page.selectOption("#from", "vadapalani"); await page.selectOption("#to", "guindy"); await page.click('#trip [type="submit"]');
    await page.click('[data-trip="listen"]');
    const [lang, words] = (await page.evaluate(() => window.said)).at(-1);
    assert.equal(lang, "en-IN");
    assert.match(words, /^Start at Vadapalani\..*Change at Alandur\..*Get off at Guindy\.$/);
    await page.close();
  });
};

groups.control = async () => {
  for (const [kind, base, extra] of [["laptop", DESK, ""], ["phone", PHONE, "&view=simple"], ["small phone in Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "&view=simple&lang=ta"]]) {
    await check(`control room, ${kind}: a delay spreads, a station closes, and the passenger map is untouched`, async () => {
      const page = await open(`t=12:00&q=low${extra}`, base);
      const real = () => page.evaluate(() => window.__metro.tables.map((t) => [t.runTime, t.cycle, t.trains.filter((x) => x.running).length]));
      const before = await real();
      if (kind !== "laptop") await page.click("#filters");
      await page.click("[data-control]:visible");
      await page.waitForSelector("#control[open]");
      const said = () => text(page, "#control-said");
      const ta = kind.includes("Tamil");
      await until(page, () => document.querySelector("#control-said").innerText);
      if (!ta) assert.match(await said(), /All trains are on time/);
      await page.selectOption("#control-train", "Blue 04");
      await page.click('[data-do="hold"][data-n="20"]');
      await page.click('[data-do="speed"][data-n="60"]');
      await until(page, () => document.querySelectorAll("#control-said li").length >= 3, null, { timeout: 60_000 });
      if (!ta) assert.match(await said(), /The delay reaches [2-9] trains from here on\. Everything is on time again by about \d+:\d\d [AP]M/);
      await page.selectOption("#control-station", "alandur");
      await page.click('[data-do="shut"]'); await page.waitForTimeout(400);
      assert.match(await said(), ta ? /ஆலந்தூர் மூடப்பட்டுள்ளது/ : /Alandur is closed[\s\S]*Guindy[\s\S]*Nobody can change lines here/);
      if (ta) assert.doesNotMatch((await text(page, "#control")).replace(/[AP]M/g, ""), /[A-Za-z]{3,}/);
      const bad = await page.evaluate(() => [...document.querySelectorAll("#control, #control button")].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.textContent.slice(0, 40)));
      assert.deepEqual(bad, []);
      await shot(page, `control-${kind.replaceAll(" ", "-")}`);
      await page.click('[data-do="shut"]'); await page.waitForTimeout(400);
      assert.doesNotMatch(await said(), /Alandur is closed|மூடப்பட்டுள்ளது/);
      await page.click('[data-do="reset"]'); await page.waitForTimeout(400);
      assert.equal(await page.locator("#control-said li").count(), 0);
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#control[open]").count(), 0);
      const after = await real();
      after.forEach((t, i) => assert.deepEqual(t.slice(0, 2), before[i].slice(0, 2)));
      assert.ok(Math.abs(after[0][2] - before[0][2]) <= 1);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
};

groups.plan = async () => {
  const go = async (page, from, to) => {
    await page.fill("#door-from", from); await page.press("#door-from", "Enter");
    await page.fill("#door-to", to); await page.press("#door-to", "Enter");
    await page.waitForSelector("#door-way .ends h3");
  };
  for (const [kind, base, extra] of [["laptop in 3D", DESK, ""], ["phone", PHONE, "&view=simple"], ["phone in 3D", PHONE, ""], ["small phone in Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "&view=simple&lang=ta"], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }, "&view=simple"]]) {
    await check(`trip planner, ${kind}: Tambaram to Chennai Central, both ways to go, and back`, async () => {
      const page = await open(`t=07:00&q=low${extra}`, base);
      const slug = kind.replaceAll(" ", "-");
      const ta = kind.includes("Tamil");
      const asked = [];
      page.on("request", (r) => asked.push(r.url()));
      await page.click('button[data-tab="ticket"]:visible'); await page.click("#ticket-close");
      assert.ok(!asked.some((u) => /places|transit/.test(u)), "timetables load only when wanted");
      await page.click('button[data-tab="plan"]:visible');
      await page.waitForSelector("#door-from");
      await layout(page);
      await page.fill("#door-from", ta ? "தாம்பரம்" : "tambaram");
      await page.waitForSelector("#door-from-list li");
      await shot(page, `plan-list-${slug}`);
      await go(page, "tambaram", "chennai central");
      assert.equal(await page.locator(".ways button").count(), 2);
      await page.waitForTimeout(1500);
      const picture = () => page.evaluate(() => document.querySelector("#simple").toDataURL());
      const first = await picture();
      await layout(page);
      await shot(page, `plan-${slug}`);
      await page.click('[data-door="easiest"]');
      assert.equal(await page.getAttribute('[data-door="easiest"]', "aria-pressed"), "true");
      if (ta) assert.match(await text(page, "#door-way"), /புறநகர் ரயில்/);
      else assert.match(await text(page, "#door-way"), /Suburban train to[\s\S]*Leaves Tambaram at 7:\d\d AM[\s\S]*Get off at/);
      await page.waitForTimeout(1500);
      assert.notEqual(await picture(), first, "the map shows the other way");
      await layout(page);
      await shot(page, `plan-easiest-${slug}`);
      await page.click('[data-door="back"]');
      if (!ta) assert.match(await text(page, "#door-way .ends h3"), /Chennai Central.* to Tambaram/);
      await page.click('[data-door="change"]');
      assert.ok(await page.isVisible("#door-to"));
      await page.click("#plan-close");
      assert.equal(await page.isVisible("#plan"), false);
      if (kind.includes("3D")) {
        await page.waitForTimeout(500);
        assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#scene")).visibility), "visible", "the city is back");
      }
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
  await check("trip planner: unknown words, the same place twice, a near place, a ticket, and late at night", async () => {
    const page = await open("t=23:50&view=simple", DESK);
    await page.click('button[data-tab="plan"]:visible'); await page.waitForSelector("#door-from");
    await page.fill("#door-from", "qqzzxx"); assert.match(await text(page, "#door-from-list"), /No place found/);
    await page.press("#door-from", "Escape"); await page.click('#door [type="submit"]'); assert.match(await text(page, "#door-say"), /Choose a place from the list for both/);
    await page.fill("#door-from", "mylapore"); await page.press("#door-from", "Enter"); await page.fill("#door-to", "mylapore"); await page.press("#door-to", "Enter");
    assert.match(await text(page, "#door-say"), /two different places/);
    await page.fill("#door-to", "kapaleeshwarar temple"); await page.press("#door-to", "Enter");
    assert.match(await text(page, "#door-way"), /Walking is the quickest way[\s\S]*Walk to/);
    await page.click('[data-door="change"]'); await go(page, "velachery", "anna nagar east");
    assert.match(await text(page, "#door-way"), /min[\s\S]*Leave at/);
    await page.close();
    const day = await open("t=12:00&view=simple", DESK);
    await day.click('button[data-tab="plan"]:visible'); await day.waitForSelector("#door-from");
    await go(day, "alandur", "egmore");
    await day.click('[data-door="ticket"]');
    assert.match(await text(day, "#fare"), /₹\d+/);
    assert.equal(await day.isVisible("#plan"), false);
    await day.close();
  });
  await check("trip planner: a file that will not load says so, and opening it again works", async () => {
    const page = await open("t=12:00&view=simple", PHONE, (p) => p.route("**/transit.json", (r) => r.abort(), { times: 1 }));
    await page.click('button[data-tab="plan"]:visible');
    await page.waitForFunction(() => /could not load/.test(document.querySelector("#door").textContent));
    await page.click("#plan-close"); await page.click('button[data-tab="plan"]:visible');
    await page.waitForSelector("#door-from");
    await page.close();
  });
  await check("trip planner: a phone six times slower than this computer", async () => {
    const page = await open("t=09:00&view=simple", PHONE);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    const time = async (run) => { const t = Date.now(); await run(); return Date.now() - t; };
    const opened = await time(async () => { await page.click('button[data-tab="plan"]:visible'); await page.waitForSelector("#door-from"); });
    await page.fill("#door-from", "tambaram"); await page.press("#door-from", "Enter"); await page.fill("#door-to", "ennore");
    const found = await time(async () => { await page.press("#door-to", "Enter"); await page.waitForSelector(".ways"); });
    const frames = await page.evaluate(() => new Promise((done) => { let n = 0; const t = performance.now(); const f = () => { n++; performance.now() - t < 2000 ? requestAnimationFrame(f) : done(n / 2); }; f(); }));
    assert.ok(opened < 4000 && found < 2500, `${opened} ms to open, ${found} ms to search`);
    await page.close();
    return `${opened} ms to open, ${found} ms to search, ${frames.toFixed(0)} frames a second`;
  });
};

groups.home = async () => {
  for (const [kind, base, extra] of [["laptop in 3D", DESK, "q=low"], ["phone in 3D", PHONE, ""], ["phone", PHONE, "view=simple"], ["small phone in Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "view=simple&lang=ta"], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }, "view=simple"]]) {
    await check(`home map, ${kind}: shows bus roads and local trains, and Filters hides each`, async () => {
      const page = await open(`t=13:00&paused&${extra}`, base);
      await page.waitForSelector("#key.ready");
      await page.waitForTimeout(1500);
      await layout(page);
      assert.ok(await page.isVisible("#key"));
      await shot(page, `home-${kind.replaceAll(" ", "-")}`);
      const flat = extra.includes("simple");
      const picture = async () => { await page.waitForTimeout(400); return flat ? page.evaluate(() => document.querySelector("#simple").toDataURL()) : (await page.screenshot()).toString("base64"); };
      await filters(page);
      const all = await picture();
      await page.click("#show-bus");
      const noBus = await picture();
      assert.notEqual(noBus, all, "bus roads go");
      await page.click("#show-rail");
      assert.notEqual(await picture(), noBus, "local trains go");
      await filters(page); await page.click("#filters");
      assert.equal(await page.isVisible("#key"), false, "nothing to explain");
      await filters(page); await page.click("#show-rail"); await page.click("#filters");
      assert.ok(await page.isVisible("#key-rail"));
      assert.equal(await page.isVisible("#key-bus"), false);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
  await check("home map: without the file for buses and local trains, the metro still shows", async () => {
    const page = await open("t=13:00&view=simple", PHONE, (p) => p.route("**/lines.json", (r) => r.abort()));
    assert.equal(await page.isVisible("#key"), false);
    assert.equal(await text(page, "#total"), "28");
    await page.close();
  });
  await check("home map: a phone six times slower than this computer", async () => {
    const page = await open("t=13:00&view=simple", PHONE);
    await page.waitForSelector("#key.ready");
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    const frames = await page.evaluate(() => new Promise((done) => { let n = 0; const t = performance.now(); const f = () => { n++; performance.now() - t < 3000 ? requestAnimationFrame(f) : done(n / 3); }; f(); }));
    // Dragging and zooming draw every road again for each picture.
    const moving = await page.evaluate(() => new Promise((done) => { let n = 0; const t = performance.now(); const { map } = window.__metro; const f = () => { n++; map.wait = 0; map.x += 20; map.k *= 1.004; performance.now() - t < 5000 ? requestAnimationFrame(f) : done(n / 5); }; f(); }));
    assert.ok(frames > 25 && moving > 12, `${frames} frames a second, ${moving} while moving`);
    await page.close();
    return `${frames.toFixed(0)} frames a second, ${moving.toFixed(0)} while moving`;
  });
};

groups.street = async () => {
  const see = (page) => page.evaluate(() => { const m = window.__metro.street; return { zoom: m.getZoom(), pitch: m.getPitch(), ...m.getCenter() }; });
  const still = async (page) => { await page.waitForTimeout(400); await until(page, () => !window.__metro.street.isMoving()); };
  /** Tap where a station is on the map. */
  const tapStation = async (page, name, touch) => {
    const [x, y] = await page.evaluate((n) => { const m = window.__metro.street; const f = m.querySourceFeatures("stations").find((g) => g.properties.name === n); const q = m.project(f.geometry.coordinates); return [q.x, q.y]; }, name);
    await (touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
  };
  for (const [kind, base, extra] of [["laptop", DESK, ""], ["phone", PHONE, ""], ["small phone in Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "&lang=ta"], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }, ""]])
    await check(`street map, ${kind}: opens on all Chennai, from our own files only`, async () => {
      const away = [];
      const page = await open(`t=13:00&paused&view=street${extra}`, base, (p) => p.on("request", (r) => !/^(http:\/\/localhost|blob:|data:)/.test(r.url()) && away.push(r.url())));
      await until(page, () => window.__metro.street.areTilesLoaded() && window.__metro.street.queryRenderedFeatures({ layers: ["cities"] }).length > 0);
      await page.waitForTimeout(800);
      await layout(page);
      const on = await page.evaluate(() => Object.fromEntries(["metro", "bus", "rail", "highway", "water", "trains"].map((id) => [id, window.__metro.street.queryRenderedFeatures({ layers: [id] }).length > 0])));
      assert.ok(Object.values(on).every(Boolean), JSON.stringify(on));
      // The whole city on a small screen is too far off for road numbers.
      if (kind === "laptop") assert.ok(await page.evaluate(() => window.__metro.street.queryRenderedFeatures({ layers: ["road-numbers"] }).length > 3));
      assert.equal(await page.isVisible("#chip"), false);
      assert.deepEqual(away, []);
      assert.deepEqual(page.errors, []);
      await shot(page, `street-${kind.replaceAll(" ", "-")}`);
      await page.close();
    });
  await check("street map, phone: tap a station, follow a train, hide lines, plan a trip and come back", async () => {
    const page = await open("t=13:00&view=street", PHONE);
    await until(page, () => window.__metro.street.areTilesLoaded());
    await tapStation(page, "Vadapalani", true);
    await until(page, () => /Vadapalani/.test(document.querySelector("#card").innerText));
    await page.click("#card .close");
    await page.click('button[data-tab="track"]:visible');
    await page.locator("[data-train]").first().click();
    await still(page);
    const a = await see(page);
    assert.ok(a.zoom > 15 && a.pitch > 40, JSON.stringify(a));
    await until(page, () => window.__metro.street.getLayer("models"), null, { timeout: 15_000 });
    await until(page, ([lng, lat]) => { const c = window.__metro.street.getCenter(); return Math.hypot(c.lng - lng, c.lat - lat) > 0.0002; }, [a.lng, a.lat], { timeout: 60_000 });
    await page.click('[data-mode="bus"]');
    await page.waitForSelector("#bus-no");
    await filters(page);
    await page.click("#show-bus");
    assert.equal(await page.evaluate(() => window.__metro.street.getLayoutProperty("bus", "visibility")), "none");
    await page.click("#filters");
    await page.click('[data-mode="metro"]');
    await page.click("#go-to");
    await page.waitForSelector("#door-to");
    // A station tapped on the map fills the empty box.
    await page.evaluate(() => window.__metro.tap("guindy"));
    await until(page, () => /Guindy/.test(document.querySelector("#door-from").value));
    assert.deepEqual(await page.evaluate(() => ["#street", "#simple"].map((s) => getComputedStyle(document.querySelector(s)).visibility)), ["visible", "hidden"]);
    await page.click("#plan-close");
    await page.click('[data-mode="bus"]');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.__metro.street.getLayoutProperty("bus", "visibility")), "none", "still hidden in Filters");
    assert.deepEqual(page.errors, []);
    await page.close();
  });
  await check("street map: a tab in the background waits, instead of giving up on the map", async () => {
    const page = await browser.newPage(DESK);
    await page.addInitScript(() => {
      // Nothing is drawn while hidden, and half a minute passes at once.
      const [draw, wait] = [window.requestAnimationFrame, window.setTimeout];
      window.away = true;
      Object.defineProperty(document, "hidden", { get: () => window.away });
      window.requestAnimationFrame = (f) => (window.away ? wait(() => window.requestAnimationFrame(f), 50) : draw(f));
      window.setTimeout = (f, ms, ...a) => wait(f, ms === 30_000 && window.away ? 300 : ms, ...a);
    });
    await page.goto(`http://localhost:${port}/?shot&t=13:00&view=street`);
    await page.waitForTimeout(1500);
    assert.ok(!(await page.evaluate(() => window.__metro?.street)));
    await page.evaluate(() => { window.away = false; document.dispatchEvent(new Event("visibilitychange")); });
    await until(page, () => window.__metro?.street, null, { timeout: 15_000 });
    assert.ok(await page.evaluate(() => document.body.classList.contains("street")));
    await page.close();
  });
  await check("street map: the main link opens it, whatever was chosen before, and the language changes its names", async () => {
    const plain = await browser.newPage(DESK);
    await plain.addInitScript(() => localStorage.setItem("view", "simple"));
    await plain.goto(`http://localhost:${port}/`);
    await until(plain, () => document.querySelector("#scene.ready, .maplibregl-canvas") && document.body.classList.contains("street"), null, { timeout: 30_000 });
    await plain.close();
    const page = await open("view=&t=13:00", DESK);
    await until(page, () => window.__metro?.street, null, { timeout: 30_000 });
    const names = () => page.evaluate(() => JSON.stringify(window.__metro.street.getLayoutProperty("cities", "text-field")));
    const english = await names();
    await page.click("#lang");
    assert.notEqual(await names(), english);
    await page.click("#lang");
    await page.click('[data-mode="rail"]');
    await filters(page);
    assert.equal(await page.locator("#view [data-view]").count(), 0);
    assert.ok(await page.isVisible("#show-rail") && await page.isVisible("#traffic") && await page.isVisible("#live"));
    await layout(page);
    await shot(page, "street-filters");
    assert.deepEqual(page.errors, []);
    await page.close();
  });
  await check("street map: a download that hangs is tried again, or offers to", async () => {
    const page = await browser.newPage(PHONE);
    let asked = 0;
    // The first request never answers.
    await page.route("**/data/metro.json", (r) => (asked++ ? r.continue() : undefined));
    let held = true;
    await page.route("**/street-*.js", (r) => (held ? undefined : r.continue()));
    await page.goto(`http://localhost:${port}/?t=13:00`, { waitUntil: "commit" });
    await until(page, () => /slow/.test(document.querySelector("#chip-say").textContent), null, { timeout: 40_000 });
    assert.ok(asked > 1);
    await layout(page);
    held = false;
    await page.evaluate(() => document.querySelector("#where[open]")?.close());
    await page.click("#chip-3d");
    await until(page, () => document.body.classList.contains("street") && document.querySelector(".maplibregl-canvas"), null, { timeout: 20_000 });
    await page.close();
  });
  await check("street map: after one visit it opens without internet, with the trains, the planner and a note", async () => {
    const page = await browser.newPage({ ...PHONE, serviceWorkers: "allow" });
    const go = async () => {
      await page.goto(`http://localhost:${port}/?shot&view=&t=13:00`, { waitUntil: "commit" });
      await until(page, () => window.__metro?.stats.ready && document.body.classList.contains("street"), null, { timeout: 30_000 });
    };
    await go();
    // It keeps things once the opening is over, one after another.
    const kept = () => page.evaluate(async () => (await Promise.all(["./", "data/transit.json", "data/stops.json"].map((u) => caches.match(new URL(u, location.origin).href)))).every(Boolean) && (await (await caches.open("tiles")).keys()).length > 5);
    for (let i = 0; !(await kept()); i++) assert.ok(i < 60, "nothing kept"), await page.waitForTimeout(1000);
    await page.context().setOffline(true);
    await go();
    await page.waitForSelector("#chip:not([hidden])");
    assert.match(await text(page, "#chip"), /No internet/);
    await layout(page);
    await until(page, () => window.__metro.street.areTilesLoaded() && window.__metro.street.queryRenderedFeatures({ layers: ["water"] }).length > 0, null, { timeout: 20_000 });
    await shot(page, "offline");
    await page.click('[data-mode="metro"]');
    await until(page, () => document.querySelector("#ride dl"), null, { timeout: 20_000 });
    await page.click('[data-mode="bus"]');
    await page.fill("#bus-no", "21G");
    await page.press("#bus-no", "Enter");
    await page.waitForSelector("#bus-way .stops li");
    await page.context().setOffline(false);
    await until(page, () => document.querySelector("#chip").hidden);
    await page.close();
  });
  await check("street map: without its code, the simple map takes over; without its tiles, the metro still shows", async () => {
    const page = await browser.newPage(PHONE);
    await page.route("**/street-*.js", (r) => r.abort());
    await page.goto(`http://localhost:${port}/?t=13:00&view=street`);
    await until(page, () => /simple map/.test(document.querySelector("#chip-say").textContent), null, { timeout: 20_000 });
    assert.ok(await page.isVisible("#simple"));
    await page.close();
    const bare = await open("t=13:00&view=street", PHONE, (p) => p.route("**/chennai.pmtiles", (r) => r.abort()));
    await until(bare, () => window.__metro.street.queryRenderedFeatures({ layers: ["metro"] }).length > 0);
    await bare.close();
  });
  await check("street map: the browser behind Safari shows it, with the 3D parts", async () => {
    const safari = await webkit.launch(process.env.WEBKIT ? { executablePath: process.env.WEBKIT } : {});
    const page = await open("t=13:00&view=street&at=alandur", DESK, null, safari);
    await until(page, () => window.__metro.street.getLayer("models"), null, { timeout: 20_000 });
    await page.waitForTimeout(1500);
    assert.deepEqual(page.errors, []);
    await shot(page, "street-safari");
    await safari.close();
  });
  await check("street map: a phone six times slower than this computer", async () => {
    const page = await browser.newPage(PHONE);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    const start = Date.now();
    await page.goto(`http://localhost:${port}/?shot&t=13:00&view=street`);
    await until(page, () => window.__metro?.stats.ready, null, { timeout: 40_000 });
    const opened = Date.now() - start;
    await page.waitForTimeout(3000);
    const rate = (how) => page.evaluate((h) => new Promise((done) => { let n = 0; const m = window.__metro.street; const t = performance.now(); const f = () => { n++; if (h === "pan") m.panBy([3, 2], { duration: 0 }); if (h === "zoom") m.jumpTo({ zoom: m.getZoom() + 0.012 }); performance.now() - t < 4000 ? requestAnimationFrame(f) : done(n / 4); }; f(); }), how);
    const [rest, pan, zoom] = [await rate(""), await rate("pan"), await rate("zoom")];
    await page.evaluate(() => window.__metro.street.jumpTo({ center: [80.2015, 13.0044], zoom: 16.5, pitch: 55 }));
    await until(page, () => window.__metro.street.getLayer("models"), null, { timeout: 30_000 });
    await page.waitForTimeout(3000);
    const near = await rate("pan");
    const note = `${(opened / 1000).toFixed(1)} s to open; frames a second: ${[rest, pan, zoom, near].map((x) => x.toFixed(0)).join(", ")} at rest, dragging, zooming, dragging in 3D`;
    assert.ok(rest > 25 && pan > 15 && zoom > 12 && near > 12, note);
    await page.close();
    return note;
  });
};

groups.fly = async () => {
  // Stand-in for the live service: one bus of each kind along 70V, and one whose kind is not given.
  const paths = JSON.parse(await readFile(new URL("../public/data/ways/70V.json", import.meta.url), "utf8"));
  const { stops, routes } = JSON.parse(await readFile(new URL("../public/data/transit.json", import.meta.url), "utf8"));
  const trips = (r) => r[4].reduce((n, l) => n + l[1].length, 0);
  const end = (r) => stops[r[2].reduce((a, d) => a + d, 0)][0];
  // The way that the panel shows first: the one with the most buses a day.
  const ways = Map.groupBy(routes.filter((r) => r[0] === 0 && r[1] === "70V"), end);
  const [way] = [...ways.values()].sort((a, b) => b.reduce((n, r) => n + trips(r), 0) - a.reduce((n, r) => n + trips(r), 0));
  const work = way.sort((a, b) => trips(b) - trips(a)).flatMap((r) => r[5]).find((w) => paths[w]);
  const steps = paths[work];
  const sum = [0, 0];
  const road = Array.from({ length: steps.length / 2 }, (_, i) => [(sum[0] += steps[i * 2] / 2), (sum[1] += steps[i * 2 + 1] / 2)]);
  const kinds = [{}, { service: "Express" }, { service: "Deluxe" }, { ac: true, electric: true }, { service: "Premium", ac: true }];
  const buses = kinds.map((k, i) => {
    const n = Math.round(((i + 1) * road.length) / 7);
    const [[x, z], [x2, z2]] = [road[n], road[n + 1]];
    return { bus: `T${i}`, plate: "", lon: cfg.LON0 + x / (cfg.M_PER_DEG_LON_EQUATOR * Math.cos((cfg.LAT0 * Math.PI) / 180)), lat: cfg.LAT0 - z / cfg.KY, bearing: (Math.atan2(x2 - x, z - z2) * 180) / Math.PI, fix_age_s: 5, trip_id: `${work}-S-UP-1`, ...k };
  });
  const live = async (p) => (await at("13:00")(p), p.route("https://api.reclaim.city/**", (r) => r.fulfill({ json: { buses }, headers: { "access-control-allow-origin": "*" } })));
  const see = (page) => page.evaluate(() => { const m = window.__metro.street; return { zoom: m.getZoom(), pitch: m.getPitch(), lng: m.getCenter().lng, lat: m.getCenter().lat }; });
  const landed = (page, zoom) => until(page, (z) => window.__metro.street.getZoom() > z && !window.__metro.street.isMoving(), zoom, { timeout: 15_000 });
  const sizes = [["laptop", DESK, ""], ["phone", PHONE, ""], ["small phone, Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "&lang=ta"], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }, ""]];
  await check("fly: no panel covers another in short and in between windows", async () => {
    for (const [width, height, extra] of [[1366, 640, ""], [930, 800, ""], [1024, 520, "&lang=ta"], [932, 430, ""], [844, 390, "&lang=ta"]]) {
      const page = await open(`view=street${extra}`, { viewport: { width, height } }, live);
      for (const mode of ["", "metro", "rail", "bus"]) {
        if (mode) { await page.click(`[data-mode="${mode}"]`); await landed(page, 16); await page.waitForTimeout(400); }
        const over = await page.evaluate(() => {
          const all = ["#top", "#modes", "#ask", "#open", "#ride", "#tabs", "#bus"].map((q) => document.querySelector(q)).filter((e) => e?.checkVisibility({ visibilityProperty: true })).map((e) => [e.id, e.getBoundingClientRect()]).filter(([, r]) => r.width && r.height);
          return all.flatMap(([a, r], i) => [...(r.top < -1 || r.bottom > innerHeight + 1 ? [`${a} is cut off`] : []), ...all.slice(i + 1).filter(([, q]) => Math.min(r.right, q.right) - Math.max(r.left, q.left) > 3 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 3).map(([b]) => `${a} and ${b}`)]);
        });
        assert.deepEqual(over, [], `${width}x${height}${extra} ${mode || "home"}`);
      }
      await page.close();
    }
  });
  const flights = sizes.map(([kind, options, extra]) => () => check(`fly, ${kind}: down to a metro train, a local train and the buses, and back up`, async () => {
    const page = await open(`view=street${extra}`, options, live);
    const name = kind.replaceAll(/[ ,]+/g, "-");
    assert.ok(!(await page.isVisible('[data-mode="city"]')));
    await layout(page);
    // Each way of travelling has its own options, and the home view has none.
    const offered = () => page.evaluate(() => [...document.querySelectorAll("#open button, #tabs button")].filter((e) => e.offsetWidth).map((e) => e.dataset.part ? `${e.dataset.tab}-${e.dataset.part}` : e.dataset.tab ?? "control").join());
    assert.equal(await offered(), "");
    for (const mode of ["metro", "rail"]) {
      await page.click(`[data-mode="${mode}"]`);
      await landed(page, 17);
      const a = await see(page);
      assert.ok(a.pitch > 50, `pitch ${a.pitch}`);
      await until(page, ([lng, lat]) => { const c = window.__metro.street.getCenter(); return Math.hypot(c.lng - lng, c.lat - lat) > 0.0003; }, [a.lng, a.lat], { timeout: 60_000 });
      assert.ok((await text(page, "#ride-say")).length > 20);
      await shot(page, `fly-${name}-${mode}`);
      await layout(page);
      assert.equal(await offered(), mode === "metro" ? "ticket,next,track,view" : "rail-next,rail-track,view");
      if (mode === "rail") {
        await page.click('[data-tab="rail"][data-part="next"]');
        await page.waitForSelector("#rail .stops li");
        await layout(page);
        await shot(page, `fly-${name}-rail-next`);
        await page.click('[data-tab="rail"][data-part="track"]');
        await page.waitForSelector("[data-local]");
        await layout(page);
        // Both ends of its run are named, and its card says the same.
        // On a wide screen the ways of travelling stay in reach.
        const wide = page.viewportSize().width >= 900;
        assert.equal(await page.isVisible("#modes"), wide);
        if (wide) {
          await page.click('[data-mode="metro"]');
          assert.equal(await page.evaluate(() => document.body.dataset.tab), "none");
          await page.click('[data-mode="rail"]');
          await page.click('[data-tab="rail"][data-part="track"]');
          await page.waitForSelector("[data-local]");
        }
        const ends = await page.evaluate(() => { const b = document.querySelector("[data-local]"); return { id: b.dataset.local, row: b.innerText }; });
        assert.match(ends.row, /( to |முதல்)[\s\S]*(Started at|புறப்பட்டது)/);
        await page.click("[data-local] >> nth=0");
        await until(page, (id) => window.__metro.riding() === id && document.querySelector("#ride-say dl"), ends.id);
        assert.ok(!(await page.isVisible("#rail")));
        await landed(page, 17);
        await filters(page);
        await layout(page);
        assert.deepEqual(await page.evaluate(() => ["#show-bus", "#show-rail", "#voice", "#live"].map((s) => !!document.querySelector(s).offsetWidth)), [false, true, false, true]);
        await page.click("#filters");
      }
      if (mode === "rail") {
        await page.selectOption("#ride-look", "ac");
        await until(page, () => /2|9/.test(document.querySelector("#ride-say label").innerText) && document.querySelector("#ride-look").value === "ac");
      }
      if (mode === "rail") { const from = await page.evaluate(() => window.__metro.chasing()); await page.click("#ride-next"); await until(page, (f) => { const c = window.__metro.chasing(); return c && Math.hypot(c.x - f.x, c.z - f.z) > 100; }, from); }
    }
    // From and To, by this way of travelling only.
    await page.click("#go-to");
    await page.waitForSelector("#door-to");
    await page.fill("#door-from", "tambaram"); await page.press("#door-from", "Enter");
    await page.fill("#door-to", "guindy"); await page.press("#door-to", "Enter");
    await page.waitForSelector("#door-way .soon-list span");
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('#door-way .rides i')].every((i) => /Train|ரயில்/.test(i.textContent))));
    // The route is on the street map, whole and clear of the panel.
    const drawn = async (slug) => {
      await until(page, () => window.__metro.street.getLayer("trip") && !window.__metro.street.isMoving() && window.__metro.street.queryRenderedFeatures({ layers: ["trip"] }).length > 0);
      await page.waitForTimeout(400);
      const { points, ends, free } = await page.evaluate(() => {
        const m = window.__metro.street;
        const p = document.querySelector("#plan").getBoundingClientRect(), top = document.querySelector("#top").getBoundingClientRect(), foot = document.querySelector("#credits").getBoundingClientRect();
        const side = p.width < innerWidth * 0.6;
        const free = !side ? [0, top.bottom, innerWidth, p.top] : p.left > innerWidth / 3 ? [0, top.bottom, p.left, foot.top] : [p.right, 0, innerWidth, foot.top];
        return { points: m.querySourceFeatures("trip").reduce((n, f) => n + f.geometry.coordinates.flat().length / 2, 0), ends: m.querySourceFeatures("trip-marks", { filter: ["==", ["get", "kind"], "end"] }).map((f) => { const q = m.project(f.geometry.coordinates); return [q.x, q.y]; }), free };
      });
      assert.ok(points > 12, `${points} points`);
      assert.ok(ends.length >= 2 && ends.every(([x, y]) => x > free[0] && x < free[2] && y > free[1] && y < free[3]), JSON.stringify({ ends, free }));
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#simple")).visibility), "hidden");
      await layout(page);
      await shot(page, `fly-${name}-trip${slug}`);
    };
    await drawn("");
    await page.click('[data-door="all"]');
    await page.waitForSelector("#door-way .ways");
    assert.equal(await page.locator('[data-door="all"]').count(), 0);
    await drawn("-all");
    await page.click("#plan-close");
    assert.equal(await page.evaluate(() => window.__metro.street.getLayoutProperty("trip", "visibility")), "none");
    await landed(page, 17);
    assert.match(await text(page, "#go-from"), /Tambaram|தாம்பரம்/);
    await layout(page);
    await page.click('[data-mode="city"]');
    // A railway station and a bus stop tell about themselves when they are tapped.
    const tap = async (x, z, zoom, what) => {
      await page.evaluate(([c, zoom]) => { const m = window.__metro.street; m.stop(); m.fire("dragstart"); m.jumpTo({ center: c, zoom, pitch: 40, padding: { top: 0, left: 0, right: 0, bottom: 0 } }); }, [[cfg.LON0 + x / (cfg.M_PER_DEG_LON_EQUATOR * Math.cos((cfg.LAT0 * Math.PI) / 180)), cfg.LAT0 - z / cfg.KY], zoom]);
      await page.waitForTimeout(2500 * SLOW);
      const at = await page.evaluate(() => { const m = window.__metro.street; const p = m.project(m.getCenter()); return [p.x, p.y]; });
      await page.mouse.click(...at);
      await page.waitForSelector("#about b");
      await page.waitForSelector("#about-buses li");
      assert.ok(await page.isVisible("#you-at"));
      const said = await text(page, "#about");
      await layout(page);
      await shot(page, `fly-${name}-${what}`);
      await page.click("#about-close");
      return said;
    };
    const kodambakkam = await tap(3351, -308, 17.5, "station");
    if (!extra) { assert.match(kodambakkam, /Kodambakkam[\s\S]*Trains coming[\s\S]* to Chennai Beach\s+\d+ min\s+\d+:\d\d [AP]M\s+Timetable/); }
    const { stops: halts } = JSON.parse(await readFile(new URL("../public/data/near/4_-2.json", import.meta.url), "utf8"));
    const court = halts.find((h) => h[3] === "High Court");
    const said = await tap(court[0], court[1], 19.5, "halt");
    if (!extra) assert.match(said, /High Court[\s\S]*Buses coming[\s\S]* to [\s\S]*(Timetable|Live GPS)/);
    await page.click('[data-mode="bus"]');
    await page.waitForSelector("#bus-no");
    assert.equal(await offered(), "bus-find,bus-track,bus-fare,bus-types,view");
    await layout(page);
    await shot(page, `fly-${name}-find`);
    await page.click('[data-part="types"]');
    await page.waitForSelector("[data-kind]");
    await page.waitForTimeout(500);
    await landed(page, 17.5);
    assert.equal(await page.locator("[data-kind]:visible").count(), 8);
    await shot(page, `fly-${name}-kinds`);
    await layout(page);
    await page.click('[data-kind="gold"]');
    await landed(page, 20);
    assert.match(await text(page, '[data-kind="gold"]'), /P570S/);
    await page.click('[data-part="track"]');
    await page.fill("#bus-no", "70V"); await page.press("#bus-no", "Enter");
    await page.waitForSelector(".live [data-bus]");
    await layout(page);
    await page.click('[data-part="fare"]');
    await page.waitForSelector("#bus .fares");
    const fare = async () => Number((await text(page, "#bus .fares dd >> nth=0")).slice(1));
    const far = await fare();
    await page.selectOption("#fare-to", "1");
    await until(page, () => document.querySelector("#bus .fares dd").innerText === "₹5");
    assert.ok(far > 5 && far <= 24, `₹${far}`);
    await layout(page);
    await shot(page, `fly-${name}-fare`);
    await page.click('[data-part="find"]');
    assert.ok((await page.locator("#bus .stops li").count()) > 10);
    // Filters covers the buses and gives them back.
    await filters(page);
    assert.equal(await page.getAttribute("body", "data-ride"), "bus");
    await layout(page);
    await page.click("#filters");
    await page.waitForSelector("#bus .stops li");
    await page.click('[data-part="track"]');
    await page.waitForSelector(".live [data-bus]");
    assert.equal(await page.evaluate(() => [...window.__metro.drive.buses.values()].map((b) => b.type ?? "plain").sort().join()), "ac,deluxe,express,gold,plain");
    if (!extra) assert.match(await text(page, "#bus .live"), /Type not given/);
    await until(page, () => window.__metro.street.getZoom() > 17 && window.__metro.chasing(), null, { timeout: 20_000 });
    await page.locator('[data-bus="T3"]').click();
    await landed(page, 18.4);
    await shot(page, `fly-${name}-bus`);
    await page.click('[data-mode="city"]');
    await until(page, () => window.__metro.street.getZoom() < 11.5 && window.__metro.street.getPitch() < 1, null, { timeout: 15_000 });
    assert.ok(!(await page.isVisible("#bus")) && !(await page.isVisible("#ride")));
    assert.deepEqual(page.errors, []);
    await page.close();
  }));
  if (SLOW > 1) for (const f of flights) await f();
  else await Promise.all(flights.map((f) => f()));
  for (const [kind, options, extra] of [["laptop", DESK, ""], ["small phone, Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "&lang=ta"], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }, ""]])
    await check(`fly, ${kind}: a bus can be driven, and the bus screen comes back after it`, async () => {
      const page = await open(`view=street${extra}`, options, live);
      await page.click('[data-mode="bus"]');
      await page.waitForSelector("#bus-no");
      await page.click('#open [data-part="types"]');
      await page.click('#bus [data-bus="drive"]');
      await page.waitForSelector("#game-pedals");
      assert.ok(!(await page.isVisible("#bus")) && !(await page.isVisible("#modes")) && (await page.isVisible("#credits")));
      const boxes = await page.evaluate(() => ["#game-top", '[data-pedal="brake"]', "#game-speed", '[data-pedal="go"]', "#credits"].map((q) => document.querySelector(q).getBoundingClientRect().toJSON()));
      boxes.forEach((a, i) => (assert.ok(a.left >= 0 && a.right <= options.viewport.width && a.bottom <= options.viewport.height + 1, `box ${i}`), boxes.slice(i + 1).forEach((b, k) => assert.ok(a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1, `${i} over ${i + k + 1}`))));
      const speed = () => page.evaluate(() => Number(document.querySelector("#game-speed b")?.textContent));
      const go = await page.locator('[data-pedal="go"]').boundingBox();
      await page.mouse.move(go.x + 20, go.y + 20);
      await page.mouse.down();
      await until(page, () => Number(document.querySelector("#game-speed b").textContent) > 8, null, { timeout: 15_000 });
      await page.mouse.up();
      await page.keyboard.down("ArrowDown");
      await until(page, () => document.querySelector("#game-speed b").textContent === "0", null, { timeout: 15_000 });
      await page.keyboard.up("ArrowDown");
      assert.equal(await speed(), 0);
      // From the road the city has houses of its own, and the map gets its look back afterwards.
      const look = () => page.evaluate(() => { const m = window.__metro.street; return [m.getLayoutProperty("buildings", "visibility") ?? "visible", m.getPaintProperty("ground", "background-color"), m.getMaxPitch()].join(); });
      assert.match(await look(), /^none,.*80$/);
      await until(page, () => window.__metro.drawn().triangles > 40_000, null, { timeout: 15_000 });
      await shot(page, `fly-drive-${kind.replaceAll(/[ ,]+/g, "-")}`);
      await page.keyboard.press("Escape");
      await page.waitForSelector('#bus [data-bus="drive"]');
      assert.equal(await page.locator("#game").count(), 0);
      assert.equal(await look(), "visible,#f4f3ef,74");
      await layout(page);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  await check("fly: at night it says that nothing runs, and dragging stops the following", async () => {
    const page = await open("t=02:00&view=street", PHONE);
    await page.click('[data-mode="metro"]');
    await until(page, () => /No metro trains/.test(document.querySelector("#ride-say").innerText));
    await page.click('[data-mode="rail"]');
    await until(page, () => /No local trains/.test(document.querySelector("#ride-say").innerText));
    await layout(page);
    await page.close();
    const day = await open("t=13:00&view=street", DESK);
    await day.click('[data-mode="metro"]');
    await landed(day, 17);
    await day.mouse.move(1000, 400); await day.mouse.down(); await day.mouse.move(800, 300, { steps: 5 }); await day.mouse.up();
    assert.equal(await day.evaluate(() => window.__metro.chasing() ?? null), null);
    await day.close();
  });
  for (const [kind, options] of [["laptop", DESK], ["phone", PHONE]])
    await check(`fly, ${kind}: a metro train is followed, another can be tapped, and a tapped station is named at the top`, async () => {
      const page = await open("t=13:00&view=street", options, live);
      await page.click('[data-mode="metro"]');
      await landed(page, 17);
      const now = () => page.evaluate(() => window.__metro.following()?.id);
      const metroOn = () => page.getAttribute('[data-mode="metro"]', "aria-pressed");
      const first = await now();
      assert.ok(first);
      // Moving the map lets go of it, and one button takes it up again.
      await page.mouse.move(200, 330); await page.mouse.down(); await page.mouse.move(260, 360, { steps: 6 }); await page.mouse.up();
      await page.waitForSelector("#ride-again");
      assert.equal(await now(), undefined);
      await page.click("#ride-again");
      assert.equal(await now(), first);
      // Its times are those of the timetable.
      const want = await page.evaluate(() => { const M = window.__metro; const t = M.following(); return [t.from, t.to].map((s) => s.name.replace("Chennai International ", "")); });
      const said = await text(page, "#ride-say dl");
      for (const n of want) assert.ok(said.includes(n), said);
      assert.equal(said.match(/\d+:\d\d [AP]M/g).length, (said.match(/Next stop/) ? 3 : 2), said);
      await layout(page);
      // Beside another train on its viaduct: a tap on its front coach, well above the ground below it.
      await page.evaluate(() => { const M = window.__metro; const m = M.street; const c = M.chasing(); const o = m.getCenter(); const f = M.following(); const p = M.tables.flatMap((t) => t.trains).filter((t) => t.running && t !== f && t.phase === "moving" && t.nextIn > 25 && t.line.profile.railAt(t.d) > 5).map((t) => t.line.alignment.point(t.d)).sort((a, b) => Math.hypot(a.x - c.x, a.z - c.z) - Math.hypot(b.x - c.x, b.z - c.z))[0]; m.stop(); m.fire("dragstart"); m.jumpTo({ center: [o.lng + (p.x - c.x) / 108500, o.lat - (p.z - c.z) / 110600], zoom: 17.6, pitch: 55 }); });
      const seen = () => page.evaluate((first) => { const M = window.__metro; for (const t of M.tables.flatMap((x) => x.trains)) { if (!t.running || t.id === first || t.line.profile.railAt(t.d) < 5) continue; const q = M.onScreen(t, 30 * t.dir); if (q && q[0] > 20 && q[0] < innerWidth - 20 && document.elementFromPoint(q[0], q[1])?.className === "maplibregl-canvas") return [t.id, ...q]; } }, first);
      let s;
      for (let i = 0; i < 50 && !(s = await seen()); i++) await page.waitForTimeout(100);
      assert.ok(s, "no other train to tap");
      await (options.hasTouch ? page.touchscreen.tap(s[1], s[2]) : page.mouse.click(s[1], s[2]));
      await until(page, (id) => window.__metro.following()?.id === id, s[0]);
      assert.equal(await metroOn(), "true");
      // All its stops, while the view stays with it.
      await page.click("#ride-more");
      await page.waitForSelector("#card .run");
      assert.equal(await now(), s[0]);
      await page.click("#card .close");
      assert.equal(await now(), s[0]);
      await page.evaluate(() => window.__metro.tap("guindy"));
      await page.waitForSelector("#you-at");
      assert.equal(await text(page, "#you-at"), "You are at Guindy Station");
      assert.equal(await metroOn(), "true");
      await layout(page);
      await shot(page, `fly-${kind}-you-at`);
      await page.click("#card .close");
      assert.ok(!(await page.isVisible("#you-at")));
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  await check("fly: bus stops have signs, can be tapped as From and To, and the nearest one is the start", async () => {
    const page = await open("t=13:00&view=street", PHONE, live);
    await page.click('[data-mode="bus"]');
    await until(page, () => window.__metro.street.getLayer("bus-stops"), null, { timeout: 15_000 });
    await landed(page, 17);
    const tap = async (lng, lat) => {
      await page.evaluate((c) => { const m = window.__metro.street; m.stop(); m.fire("dragstart"); m.jumpTo({ center: c, zoom: 14.8, pitch: 0, bearing: 0, padding: { top: 0, left: 0, right: 0, bottom: 0 } }); }, [lng, lat]);
      const seen = () => page.evaluate(() => { const m = window.__metro.street; return m.queryRenderedFeatures({ layers: ["bus-stops"] }).map((f) => ({ name: f.properties.name, ...m.project(f.geometry.coordinates) })).find((p) => p.x > 30 && p.x < 350 && document.elementFromPoint(p.x, p.y)?.className === "maplibregl-canvas"); });
      // The signs of the new place are drawn a moment after the jump.
      await page.waitForTimeout(600);
      let s;
      for (let i = 0; i < 50 && !(s = await seen()); i++) await page.waitForTimeout(100);
      assert.ok(s, "no bus stop to tap");
      await page.touchscreen.tap(s.x, s.y);
      return s.name;
    };
    const from = await tap(80.2337, 13.0418);
    await until(page, (n) => document.querySelector("#about-say").innerText.includes(n), from);
    // Its name at the top, and the buses on their way, each with both ends of its run.
    assert.match(await text(page, "#you-at"), /^You are at /);
    await page.waitForSelector("#about-buses li");
    const row = await text(page, "#about-buses li >> nth=0");
    assert.match(row, / to [\s\S]*min[\s\S]*[AP]M[\s\S]*(Timetable|Live GPS)/);
    await layout(page);
    await shot(page, "fly-phone-bus-stop");
    await page.click("#about-pull");
    assert.equal(await page.getAttribute("#about-pull", "aria-expanded"), "true");
    await layout(page);
    await page.click('[data-end="from"]');
    assert.ok(!(await page.isVisible("#you-at")));
    await until(page, (n) => document.querySelector("#door-from")?.value === n, from);
    const to = await tap(80.2207, 13.0085);
    await until(page, () => document.querySelector("#door-way .ways"));
    assert.ok((await text(page, "#door-way")).includes(to));
    assert.deepEqual(page.errors, []);
    await page.context().grantPermissions(["geolocation"]);
    await page.context().setGeolocation({ longitude: 80.2337, latitude: 13.0418 });
    await page.click('[data-door="change"]');
    await page.click("#door-me");
    await until(page, () => /Nearest bus stop/.test(document.querySelector("#door-say").innerText) || /Panagal|Pondy|Nagar/.test(document.querySelector("#door-from").value));
    await page.close();
  });
  for (const [kind, options] of [["laptop", DESK], ["phone", PHONE]])
    await check(`fly, ${kind}: a trip lists its buses, one can be tracked, and it goes back to the trip`, async () => {
      const page = await open("view=street", options, live);
      await page.click('[data-mode="bus"]');
      await page.waitForSelector("#bus-no");
      await page.click("#go-from");
      await page.waitForSelector("#door-from");
      await page.fill("#door-from", "royapettah new college"); await page.press("#door-from", "Enter");
      await page.fill("#door-to", "poonamallee"); await page.press("#door-to", "Enter");
      const row = page.locator("#door-buses button").first();
      await row.waitFor();
      const said = await row.innerText();
      assert.match(said, / to [\s\S]*Reaches [\s\S]*[AP]M[\s\S]*min[\s\S]*(Timetable|Live GPS)/);
      await layout(page);
      const no = said.split("\n")[0];
      await row.click();
      await until(page, (n) => document.querySelector("#bus-way h3")?.innerText.startsWith(`Bus ${n}`), no);
      assert.equal(await page.evaluate(() => document.body.dataset.part), "track");
      await layout(page);
      await page.click("#bus-back");
      await page.waitForSelector("#door-buses button");
      assert.match(await text(page, "#door-way .ends h3"), /Royapettah New College to Poonamallee/);
      assert.ok(!(await page.isVisible("#bus-back")));
      await page.click("#plan-close");
      // A local train tells the same as a metro train, from a tap on its last coaches.
      await page.click('[data-mode="rail"]');
      await landed(page, 17);
      const id = await page.evaluate(() => window.__metro.riding());
      await page.mouse.move(200, 330); await page.mouse.down(); await page.mouse.move(245, 350, { steps: 5 }); await page.mouse.up();
      await page.waitForSelector("#ride-again");
      let q;
      for (let i = 0; i < 40 && !q; i++) { q = await page.evaluate((id) => { for (const k of [-3, -2, 2, 3]) { const p = window.__metro.onRail(id, k * 21); if (p && document.elementFromPoint(p[0], p[1])?.className === "maplibregl-canvas") return p; } }, id); if (!q) await page.waitForTimeout(100); }
      assert.ok(q, "no local train to tap");
      await (options.hasTouch ? page.touchscreen.tap(...q) : page.mouse.click(...q));
      await page.waitForSelector("#ride-again", { state: "hidden" });
      assert.equal(await page.evaluate(() => window.__metro.riding()), id);
      const times = await text(page, "#ride-say dl");
      assert.match(times, /From[\s\S]*[AP]M[\s\S]*Last stop[\s\S]*[AP]M/);
      if (!options.hasTouch) assert.match(await text(page, "#per-line"), /^\s*Local trains\s*$/);
      await page.click("#ride-more");
      await page.waitForSelector("#about-buses .stops li");
      await layout(page);
      await page.click("#about-close");
      assert.equal(await page.evaluate(() => window.__metro.riding()), id);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  await check("fly: each way of travelling shows only its own things, and the top view shows all three", async () => {
    const page = await open("t=13:00&view=street", PHONE, live);
    await until(page, () => window.__metro.street.getLayer("models"), null, { timeout: 20_000 });
    const shown = () => page.evaluate(() => ["metro", "bus", "rail"].filter((id) => window.__metro.street.getLayoutProperty(id, "visibility") !== "none").join());
    const moving = async () => { const at = () => page.evaluate(() => JSON.stringify(window.__metro.locals().running.map((t) => t.spot.x))); const was = await at(); await page.waitForTimeout(500); return (await at()) !== was; };
    assert.equal(await shown(), "metro,bus,rail");
    for (const mode of ["bus", "metro", "rail"]) {
      await page.click(`[data-mode="${mode}"]`);
      await page.waitForTimeout(400);
      assert.equal(await shown(), mode);
      assert.equal(await moving(), mode === "rail", `local trains in ${mode}`);
    }
    await page.click('[data-mode="city"]');
    await page.waitForTimeout(400);
    assert.equal(await shown(), "metro,bus,rail");
    await page.close();
  });
  await check("fly: a phone six times slower than this computer", async () => {
    const page = await open("t=13:00&view=street", PHONE, async (p) => { await live(p); await (await p.context().newCDPSession(p)).send("Emulation.setCPUThrottlingRate", { rate: 6 }); });
    const rate = () => page.evaluate(() => new Promise((done) => { let n = 0; const t = performance.now(); const f = () => { n++; performance.now() - t < 3000 ? requestAnimationFrame(f) : done(Math.round(n / 3)); }; f(); }));
    // The 3D parts are fetched and built just after the map opens.
    await until(page, () => window.__metro.street.getLayer("models"), null, { timeout: 20_000 });
    await page.waitForTimeout(500);
    const seen = [];
    for (const mode of ["metro", "rail", "bus"]) {
      await page.click(`[data-mode="${mode}"]`);
      seen.push(await rate());
      await landed(page, 17);
      seen.push(await rate());
    }
    await page.click("#go-from");
    await page.waitForSelector("#door-from");
    await page.fill("#door-from", "tambaram"); await page.press("#door-from", "Enter");
    await page.fill("#door-to", "guindy"); await page.press("#door-to", "Enter");
    await page.waitForSelector("#door-way .ways");
    seen.push(await rate());
    const note = `with a trip: ${seen[6]}; frames a second flying and following: metro ${seen[0]}, ${seen[1]}; local ${seen[2]}, ${seen[3]}; buses ${seen[4]}, ${seen[5]}`;
    assert.ok(Math.min(...seen) > 12, note);
    await page.close();
    return note;
  });
  await check("fly: the browser behind Safari flies to all three", async () => {
    const safari = await webkit.launch(process.env.WEBKIT ? { executablePath: process.env.WEBKIT } : {});
    const page = await open("t=13:00&view=street", DESK, live, safari);
    for (const mode of ["metro", "rail", "bus"]) { await page.click(`[data-mode="${mode}"]`); await page.waitForTimeout(500); await landed(page, 17); }
    await page.waitForTimeout(3500);
    await shot(page, "fly-safari");
    assert.deepEqual(page.errors, []);
    await safari.close();
  });
};

groups.bus = async () => {
  // Stand-in for the live service: three 21G buses along its busiest way, and one with no trip.
  const { stops, routes } = JSON.parse(await readFile(new URL("../public/data/transit.json", import.meta.url), "utf8"));
  const count = (r) => r[4].reduce((n, l) => n + l[1].length, 0);
  const most = (list, key) => { const n = new Map(); for (const r of list) n.set(key(r), (n.get(key(r)) ?? 0) + count(r)); return [...n].sort((a, b) => b[1] - a[1])[0]; };
  const end = (r) => stops[r[2].reduce((a, d) => a + d, 0)][0];
  const all = routes.filter((r) => r[0] === 0 && r[1] === "21G");
  const [seq] = most(all.filter((r) => end(r) === most(all, end)[0]), (r) => r[2].join());
  const main = all.find((r) => r[2].join() === seq);
  let s = 0;
  const line = main[2].map((d) => stops[(s += d)]);
  const lonlat = (x, z) => ({ lon: cfg.LON0 + x / (cfg.M_PER_DEG_LON_EQUATOR * Math.cos((cfg.LAT0 * Math.PI) / 180)), lat: cfg.LAT0 - z / cfg.KY });
  const answer = (shift) => ({ buses: [[8, "J1727"], [15, "K0429"], [22, "K0181"]].map(([i, bus]) => {
    const [a, b] = [line[i], line[i + 1]];
    const f = 0.3 + shift;
    return { bus, plate: `TN01AN${bus.slice(1)}`, ...lonlat(a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f), bearing: (Math.atan2(b[1] - a[1], a[2] - b[2]) * 180) / Math.PI, fix_age_s: 130, trip_id: `${main[5][0]}-S-UP-1`, low_floor: true };
  }).concat({ bus: "K9999", plate: "", ...lonlat(0, 0), bearing: 0, fix_age_s: 30 }) });
  const live = (reply) => async (p) => { let n = 0; await p.route("https://api.reclaim.city/**", (r) => reply(r, n++)); };
  const good = live((r, n) => r.fulfill({ json: answer(n * 0.1), headers: { "access-control-allow-origin": "*" } }));
  const pick = async (page, no) => {
    if (!(await page.isVisible("#bus-no"))) await page.click('button[data-tab="bus"]:visible');
    await page.waitForSelector("#bus-no"); await page.fill("#bus-no", no); await page.press("#bus-no", "Enter");
    await page.waitForSelector("#bus-way h3");
  };
  for (const [kind, base, extra] of [["laptop in 3D", DESK, "q=low"], ["phone", PHONE, "view=simple"], ["small phone in Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "view=simple&lang=ta"], ["phone on its side", { ...PHONE, viewport: { width: 844, height: 390 } }, "view=simple"]]) {
    await check(`MTC buses, ${kind}: find a route, see its stops and buses, track one, and go back`, async () => {
      const page = await open(extra, base, good);
      const slug = kind.replaceAll(" ", "-");
      const ta = kind.includes("Tamil");
      await page.click('button[data-tab="bus"]:visible'); await page.waitForSelector("#bus-no");
      await layout(page);
      await page.fill("#bus-no", "21");
      await page.waitForSelector("#bus-no-list li");
      await shot(page, `bus-list-${slug}`);
      await pick(page, "21g");
      await page.waitForSelector(".live button");
      assert.equal(await page.locator(".live button").count(), 3);
      assert.ok((await page.locator("#bus-way .stops li").count()) === line.length);
      if (!ta) assert.match(await text(page, "#bus-way"), /Bus 21G[\s\S]*3 buses on the road now[\s\S]*Next stop[\s\S]*GPS 2 min ago[\s\S]*Reclaim Chennai/);
      await page.waitForTimeout(1500);
      const picture = () => page.evaluate(() => document.querySelector("#simple").toDataURL());
      const first = await picture();
      await layout(page);
      await shot(page, `bus-${slug}`);
      await page.click('.live [data-bus="K0429"]');
      await page.waitForTimeout(1500);
      assert.notEqual(await picture(), first, "the map moves to the bus");
      if (!ta) assert.match(await text(page, "#bus-way"), /TN01AN0429[\s\S]*about \d+ min/);
      await layout(page);
      await shot(page, `bus-track-${slug}`);
      await page.click('[data-bus="stop"]');
      assert.equal(await page.locator(".live button").count(), 3);
      if ((await page.locator("[data-way]").count()) > 1) { await page.click('[data-way="1"]'); assert.equal(await page.getAttribute('[data-way="1"]', "aria-pressed"), "true"); }
      await page.click('[data-bus="change"]');
      assert.ok(await page.isVisible("#bus-no"));
      await page.click("#bus-close");
      assert.equal(await page.isVisible("#bus"), false);
      if (kind.includes("3D")) {
        await page.waitForTimeout(500);
        assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector("#scene")).visibility), "visible", "the city is back");
      }
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
  await check("MTC buses: positions refresh, stop when closed, and are not asked for at another time of day", async () => {
    const asked = [];
    const page = await open("view=simple", PHONE, async (p) => { await good(p); p.on("request", (r) => r.url().includes("reclaim") && asked.push(r.url())); });
    await pick(page, "21G"); await page.waitForSelector(".live button");
    await page.waitForTimeout(16_000);
    assert.equal(asked.length, 2, "asks again after 15 seconds");
    await page.click("#bus-close"); await page.waitForTimeout(16_000);
    assert.equal(asked.length, 2, "asks nothing once closed");
    await page.close();
    asked.length = 0;
    const then = await open("t=09:00&view=simple", PHONE, async (p) => { await good(p); p.on("request", (r) => r.url().includes("reclaim") && asked.push(r.url())); });
    await pick(then, "21G");
    assert.match(await text(then, "#bus-way"), /Live buses show only when the time is Live now/);
    assert.equal(asked.length, 0);
    await then.close();
  });
  await check("MTC buses: when the live service is down, the route and timetable still show", async () => {
    const page = await open("view=simple", PHONE, live((r) => r.abort()));
    await pick(page, "570");
    await page.waitForFunction(() => /Live buses could not load/.test(document.querySelector("#bus-way").textContent));
    assert.ok((await page.locator("#bus-way .stops li").count()) > 5);
    await page.close();
  });
  await check("MTC buses: a phone six times slower than this computer", async () => {
    const page = await open("view=simple", PHONE, good);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    const t = Date.now();
    await page.click('button[data-tab="bus"]:visible'); await page.waitForSelector("#bus-no");
    const opened = Date.now() - t;
    await page.fill("#bus-no", "21G"); await page.press("#bus-no", "Enter"); await page.waitForSelector(".live button");
    const all = Date.now() - t;
    const frames = await page.evaluate(() => new Promise((done) => { let n = 0; const t = performance.now(); const f = () => { n++; performance.now() - t < 2000 ? requestAnimationFrame(f) : done(n / 2); }; f(); }));
    assert.ok(opened < 4000 && all < 7000, `${opened} ms to open, ${all} ms to buses`);
    await page.close();
    return `${opened} ms to open, ${all} ms until buses show, ${frames.toFixed(0)} frames a second`;
  });
};

groups.last = async () => {
  for (const [kind, base, extra] of [["laptop", DESK, ""], ["phone", PHONE, ""], ["small phone in Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "&lang=ta"]]) {
    await check(`last train, ${kind}: says when to leave, reminds in time, and gives a calendar alarm`, async () => {
      const ta = kind.includes("Tamil");
      const page = await open(`t=12:00&view=simple${extra}`, base, (p) => p.clock.install({ time: new Date("2026-12-28T20:00:00+05:30") }));
      const ticket = async () => {
        await page.click('button[data-tab="ticket"]:visible');
        await page.selectOption("#from", "guindy"); await page.selectOption("#to", "egmore"); await page.click('#trip [type="submit"]');
      };
      await ticket();
      const said = await text(page, ".last");
      const [, hour, minute] = said.match(/(\d+):(\d\d) PM/);
      assert.ok(Number(hour) >= 10, said);
      if (ta) assert.doesNotMatch(said.replace(/[AP]M/g, ""), /[A-Za-z]{3,}/);
      else assert.match(said, /Leave by \d+:\d\d PM for the last train\. It leaves Guindy at/);
      const [file] = await Promise.all([page.waitForEvent("download"), page.click('[data-last="calendar"]')]);
      const ics = (await import("node:fs")).readFileSync(await file.path(), "utf8");
      const utc = new Date(Date.UTC(2026, 11, 28, Number(hour) + 12 - 5, Number(minute) - 30)).toISOString().replace(/[-:]/g, "").slice(0, 13);
      assert.match(ics, new RegExp(`DTSTART:${utc}\\d\\dZ[\\s\\S]*TRIGGER:-PT15M[\\s\\S]*END:VCALENDAR`));
      await page.click('[data-last="remind"]');
      assert.equal(await page.getAttribute('[data-last="remind"]', "aria-pressed"), "true");
      await layout(page);
      await page.locator(".last").scrollIntoViewIfNeeded(); await shot(page, `last-ticket-${kind.replaceAll(" ", "-")}`);
      assert.equal(await page.locator("#remind").isVisible(), false, "too early to remind");
      // Come back later that evening, on a fresh page.
      await page.clock.setSystemTime(new Date(Date.UTC(2026, 11, 28, Number(hour) + 12 - 5, Number(minute) - 30 - 20)));
      await page.reload(); await page.waitForSelector("#remind:not([hidden])"); await page.waitForTimeout(1200);
      const now = await text(page, "#remind");
      assert.match(now, ta ? /கடைசி ரயிலுக்கு/ : /Leave by \d+:\d\d PM for the last train from Guindy to Egmore\. (19|20|21) min left/);
      const r = await page.locator("#remind").boundingBox();
      assert.ok(r.x >= 0 && r.x + r.width <= base.viewport.width, "reminder fits");
      await shot(page, `last-remind-${kind.replaceAll(" ", "-")}`);
      await page.click('[data-remind="show"]');
      assert.match(await text(page, "#fare"), /₹/);
      await page.click('[data-remind="stop"]');
      assert.equal(await page.locator("#remind").isVisible(), false);
      assert.equal(await page.evaluate(() => localStorage.getItem("last")), null);
      await page.clock.setSystemTime(new Date("2026-12-29T00:20:00+05:30"));
      await page.reload(); await ticket();
      if (!ta) assert.match(await text(page, ".last"), /too late for tonight/);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
};

groups.lifts = async () => {
  for (const [kind, base, extra] of [["laptop", DESK, ""], ["phone", PHONE, ""], ["small phone in Tamil", { ...PHONE, viewport: { width: 320, height: 568 } }, "&lang=ta"]]) {
    await check(`step-free route, ${kind}: shows the lifts Chennai Metro lists, and says what is not confirmed`, async () => {
      const ta = kind.includes("Tamil");
      const page = await open(`t=12:00&view=simple${extra}`, base);
      const asked = [];
      page.on("request", (r) => r.url().includes("access.json") && asked.push(r.url()));
      const ticket = async (from, to) => {
        if (await page.locator('[data-trip="new"]').isVisible()) await page.click('[data-trip="new"]');
        else await page.click('button[data-tab="ticket"]:visible');
        await page.selectOption("#from", from); await page.selectOption("#to", to); await page.click('#trip [type="submit"]');
      };
      await ticket("guindy", "egmore");
      assert.equal(asked.length, 0, "nothing loads until it is wanted");
      assert.equal(await page.locator("#lifts").isVisible(), false);
      await page.click("#lifts-on"); await page.waitForSelector("#lifts .steps");
      assert.equal(await page.locator("#lifts li").count(), 3);
      assert.equal(await page.locator("#lifts .ask").count(), 0);
      const said = await text(page, "#lifts");
      if (ta) assert.doesNotMatch(said.replace(/\b[A-E]\d?\b/g, ""), /[A-Za-z]{3,}/);
      else assert.match(said, /Lifts are listed for the whole trip[\s\S]*Change at Central[\s\S]*Get off at Egmore\s+Lifts at entrances A2, B1/);
      await layout(page);
      await page.locator("#lifts-on").scrollIntoViewIfNeeded(); await shot(page, `lifts-${kind.replaceAll(" ", "-")}`);
      // It stays on for the next trip. Little Mount lists no lift to its platforms, nor does any page cover the Yellow Line at Vadapalani.
      await ticket("little-mount", "porur-junction");
      await page.waitForSelector("#lifts li.ask");
      assert.deepEqual(await page.locator("#lifts li").evaluateAll((all) => all.map((x) => x.className)), ["ask", "yes", "ask", "yes"]);
      if (!ta) assert.match(await text(page, "#lifts"), /Some parts are not confirmed[\s\S]*Not confirmed[\s\S]*Station phone: 044 2379 2036/);
      assert.equal(await page.locator('#lifts a[href="tel:04423792036"]').count(), 1);
      await layout(page);
      await page.locator("#lifts").scrollIntoViewIfNeeded(); await shot(page, `lifts-ask-${kind.replaceAll(" ", "-")}`);
      assert.equal(asked.length, 1);
      await page.click("#lifts-on");
      assert.equal(await page.locator("#lifts").isVisible(), false);
      assert.deepEqual(page.errors, []);
      await page.close();
    });
  }
};

const only = process.argv[2];
const queue = Object.entries(groups).filter(([n]) => !only || n === only);
const work = async () => {
  for (let next = queue.shift(); next; next = queue.shift()) await next[1]().catch((e) => { failed++; console.log(`FAIL  ${next[0]} stopped: ${e.message.slice(0, 400)}`); });
};
// More at once than this starves a laptop, and pages time out.
await Promise.all([work(), work(), work()]);
await browser.close();
await server.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
