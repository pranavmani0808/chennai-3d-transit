// Taps every control of the built app, on a desktop and a phone screen: node tests/ui.mjs
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { preview } from "vite";

const port = 5600 + (process.pid % 300);
const server = await preview({ preview: { port, strictPort: true }, logLevel: "error" });
const browser = await chromium.launch({ channel: "chromium", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
const errors = [];

const open = async (query, options) => {
  const page = await browser.newPage(options);
  page.setDefaultTimeout(10_000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  // Those that name no map are about the first 3D city.
  await page.goto(`http://localhost:${port}/?shot&${/view=/.test(query) ? "" : "view=3d&"}${query}`);
  await page.waitForFunction(() => window.__metro?.stats.ready, null, { timeout: 40_000 });
  return page;
};
const text = (page, sel) => page.locator(sel).innerText();
/** Screen point of something in the 3D view. */
const spot = (page, get) => page.evaluate(`(() => { const m = window.__metro; const p = (${get})(m).clone().project(m.view.camera); return [(p.x + 1) / 2 * innerWidth, (1 - p.y) / 2 * innerHeight]; })()`);
const settle = (page) => page.waitForTimeout(3300);

async function desktop() {
  const page = await open("t=12:00&at=alandur&q=medium", { viewport: { width: 1440, height: 900 } });
  const ask = async (from, to) => {
    if (from) await page.selectOption("#from", from);
    await page.selectOption("#to", to);
    await page.click('#trip [type="submit"]');
  };
  assert.equal(await page.isVisible("#ticket"), false);
  await page.click("#fare-open");
  await page.click('#trip [type="submit"]');
  assert.match(await text(page, "#trip-say"), /Choose a station/);
  await ask("chennai-international-airport", { label: "Poonamallee Bypass" });
  const fare = await text(page, "#fare");
  assert.match(fare, /Change at Alandur\s+Get off on Platform 2\. Go to Platform 4 on the upper level\. Board the Green Line train towards Central to reach Vadapalani/);
  assert.match(fare, /Change at Vadapalani\s+Get off on Platform 2\. Follow the signs to the Yellow Line\. Board the Yellow Line train towards Poonamallee Bypass\./);
  await page.click('[data-trip="back"]');
  assert.match(await text(page, "#fare"), /Start at Poonamallee Bypass\s+Go to Platform 2\. Board the Yellow Line/);
  await page.click('[data-trip="new"]');
  await ask("alandur", "alandur");
  assert.match(await text(page, "#trip-say"), /two different stations/);

  // A station in the 3D view, then its ticket button.
  await page.click("#top h1"); // let the names settle
  const name = await page.locator("#labels div", { hasText: /^Alandur$/ }).boundingBox();
  await page.mouse.click(name.x + 10, name.y + 10);
  assert.match(await text(page, "#card"), /Alandur[\s\S]*Next trains/);
  await page.click('#card [data-act="from"]');
  assert.match(await text(page, "#known"), /From\s+Alandur/);
  assert.equal(await page.isVisible("#from"), false);
  await ask(null, "vadapalani");
  assert.match(await text(page, "#fare"), /₹30/);

  // A train in the 3D view.
  await page.evaluate(() => {
    const { trains, view } = window.__metro;
    const v = trains.views.find((v) => v.state.running && v.rail > 5 && v.state.v > 15);
    window.wanted = v;
    view.follow(v);
  });
  await settle(page);
  await page.mouse.click(...(await spot(page, "() => window.wanted.centre")));
  const card = await text(page, "#card");
  assert.match(card, /Next stop[\s\S]*min/);
  assert.match(card, /All stops and times[\s\S]*min/);
  assert.equal(await page.evaluate(() => window.wanted === window.__metro.view.train), true);
  const mode = () => page.evaluate(() => window.__metro.view.mode);
  await page.click('#card [data-act="cab"]');
  assert.equal(await mode(), "cab");
  await page.click('#card [data-act="next"]');
  assert.equal(await mode(), "follow");
  await page.click('#card [data-act="release"]');
  assert.equal(await mode(), "free");
  await page.keyboard.press("Escape");
  assert.equal(await page.isVisible("#card"), false);

  // Time, light and layers.
  const now = () => page.evaluate(() => window.__metro.clock.time);
  assert.equal(await page.isVisible("#pause"), false);
  await page.click("#filters");
  await page.click("#pause");
  await page.waitForTimeout(2500); // time slows to a stop
  const held = await now();
  await page.waitForTimeout(500);
  assert.ok((await now()) - held < 0.05, "paused");
  await page.click('[data-speed="60"]');
  await page.waitForTimeout(2500);
  assert.ok((await now()) - held > 40, "60x runs fast");
  for (const l of ["7", "12", "18", "22", "clock"]) await page.click(`[data-light="${l}"]`);
  for (const b of ["#rain", "#traffic", "#names"]) await page.click(b);
  for (const q of ["low", "medium", "high"]) await page.selectOption("#quality", q);
  await page.click("#live");
  await page.waitForTimeout(300);
  const off = await page.evaluate(() => { const { clock, chennaiNow } = window.__metro; return Math.abs(clock.time - chennaiNow()); });
  assert.ok(off < 3, `Live now is ${off} s from Chennai time`);
  // The map: a station, then an empty corner.
  const box = await page.locator("#mini").boundingBox();
  await page.click("#whole");
  await page.mouse.click(box.x + 8, box.y + 8);
  await settle(page);
  assert.ok((await page.evaluate(() => window.__metro.env.range)) < 600, "map tap flies there");
  await page.close();
}

async function closed() {
  const page = await open("t=02:30&q=low", { viewport: { width: 1024, height: 700 } });
  await page.waitForSelector("#closed", { state: "visible" });
  assert.equal(await text(page, "#total"), "0");
  await page.click("#preview");
  await page.waitForFunction(() => Number(document.querySelector("#total").textContent) > 20);
  assert.equal(await page.isVisible("#closed"), false);
  await page.close();
}

async function phone() {
  const page = await open("t=12:00", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  for (const tab of ["ticket", "map", "view"]) {
    await page.tap(`button[data-tab="${tab}"]:visible`);
    for (const p of ["ticket", "map", "view"]) assert.equal(await page.isVisible(`#${p}`), p === tab, `${p} on the ${tab} tab`);
    const b = await page.locator(`#${tab}`).boundingBox();
    assert.ok(b.x >= 0 && b.x + b.width <= 390 && b.y >= 0, `${tab} fits the screen`);
    await page.screenshot({ path: `shots/phone-tab-${tab}.png` });
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  const small = await page.$$eval("button, select", (all) => all.filter((e) => e.offsetWidth && e.offsetHeight < 40 && !e.closest("#credits")).map((e) => e.id || e.textContent));
  assert.deepEqual(small, [], "touch targets");
  assert.equal(await page.inputValue("#quality"), "low");
  await page.close();
}

const checks = { desktop, closed, phone };
const results = await Promise.allSettled(Object.values(checks).map((c) => c()));
await browser.close();
await server.close();
Object.keys(checks).forEach((n, i) => console.log(results[i].status === "fulfilled" ? `ok  ${n}` : `FAIL  ${n}: ${results[i].reason.stack.slice(0, 700)}`));
for (const e of errors.slice(0, 5)) console.log(`page error: ${e.slice(0, 400)}`);
process.exit(errors.length || results.some((r) => r.status === "rejected") ? 1 : 0);
