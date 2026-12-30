// Frame rates at full sharpness, one view at a time: node tests/perf.mjs. Run it with nothing else busy.
import { chromium } from "playwright";
import { preview } from "vite";

const VIEWS = ["t=12:00", "t=21:00&at=nandanam", "t=12:00&at=koyambedu", "t=18:20&at=vadapalani&rain"];
const server = await preview({ preview: { port: 5990, strictPort: true }, logLevel: "error" });
const browser = await chromium.launch({ channel: "chromium", args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
for (const [name, options, q, slowdown] of [
  ["desktop high", { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 }, "high", 1],
  ["phone low, CPU slowed 4x", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 }, "low", 4],
])
  for (const view of VIEWS) {
    const page = await browser.newPage(options);
    await page.goto(`http://localhost:5990/?shot&view=3d&q=${q}&${view}`);
    await page.waitForFunction(() => window.__metro?.stats.ready, null, { timeout: 40_000 });
    if (slowdown > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: slowdown });
    await page.waitForTimeout(1500);
    const r = await page.evaluate(
      () => new Promise((done) => {
        const times = [];
        let last = performance.now();
        const tick = (now) => {
          times.push(now - last);
          last = now;
          if (times.length < 200) return requestAnimationFrame(tick);
          times.sort((a, b) => a - b);
          done({ mid: times[100], slow: times[190], ...window.__metro.stats });
        };
        requestAnimationFrame(tick);
      }),
    );
    console.log(`${name}  ${view}  median ${(1000 / r.mid).toFixed(0)} fps, slowest 5% ${(1000 / r.slow).toFixed(0)} fps, ${r.calls} draws, ${(r.triangles / 1e6).toFixed(1)}M tris, ratio ${r.ratio}`);
    await page.close();
  }
await browser.close();
await server.close();
