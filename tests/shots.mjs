// Screenshot checks of the built app: node tests/shots.mjs [name-filter]. Writes shots/*.png and fails on
// page errors, a black frame or a view that never loads.
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright";
import { preview } from "vite";

const VIEWS = {
  "alandur-noon": "at=alandur&t=12:00", "alandur-night": "at=alandur&t=21:00",
  "nandanam-noon": "at=nandanam&t=12:00", "nandanam-night": "at=nandanam&t=21:00",
  "koyambedu-noon": "at=koyambedu&t=12:00", "koyambedu-night": "at=koyambedu&t=21:00",
  "city-noon": "t=12:00", "city-night": "t=21:00",
  "rain-vadapalani": "at=vadapalani&t=18:20&rain",
  "rain-noon": "at=vadapalani&t=12:00&rain",
  "phone-city": "t=12:00&q=low", "phone-ticket": "t=12:00&q=low", "phone-train": "t=12:03&q=low",
  "follow-train": "t=12:03", "follow-night": "t=21:03", "cab-elevated": "t=12:03", "cab-tunnel": "t=12:03",
};
// Separate groups can run side by side: each takes its own port.
const only = process.argv[2] ?? "";
const port = 5200 + (process.pid % 400);
await mkdir("shots", { recursive: true });
const server = await preview({ preview: { port, strictPort: true }, logLevel: "error" });
const browser = await chromium.launch({ channel: "chromium", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
let failed = 0;
try {
  for (const [name, q] of Object.entries(VIEWS).filter(([n]) => n.includes(only))) {
    const phone = name.startsWith("phone");
    const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await page.goto(`http://localhost:${port}/?shot&view=3d&debug&${q}`);
    await page.waitForFunction(() => window.__metro?.stats.ready, null, { timeout: 40_000 }).catch(() => errors.push("never became ready"));
    await page.waitForTimeout(1500);
    // Pick a train that is moving, above or below ground.
    if (/train|cab|follow/.test(name))
      await page.evaluate(
        ([cab, below]) => {
          const { trains, select, view } = window.__metro;
          const v = trains.views.find((v) => v.state.running && Math.abs(v.state.v) > 15 && v.rail < -10 === below);
          select({ train: v.state });
          cab ? view.cab(v) : view.follow(v);
        },
        [name.startsWith("cab"), name.endsWith("tunnel")],
      ).then(() => page.waitForTimeout(4000));
    if (name === "phone-ticket") { await page.click('#tabs [data-tab="ticket"]'); await page.selectOption("#from", "vadapalani"); await page.selectOption("#to", "guindy"); await page.click('#trip [type="submit"]'); }
    await page.waitForFunction(() => window.__metro?.stats.ready, null, { timeout: 15_000 }).catch(() => {});
    const png = await page.screenshot({ path: `shots/${name}.png` });
    if (png.length < 60_000) errors.push(`nearly blank frame (${png.length} bytes)`);
    const s = await page.evaluate(() => window.__metro?.stats);
    console.log(`${errors.length ? "FAIL" : "ok"}  ${name}  ${s?.fps.toFixed(0)} fps  ${s?.calls} draws  ${(s?.triangles / 1e6).toFixed(1)}M tris`);
    for (const e of errors.slice(0, 4)) console.log(`      ${e.slice(0, 400)}`);
    failed += errors.length ? 1 : 0;
    await page.close();
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
