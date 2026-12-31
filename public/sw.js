// Keeps what a visitor has opened, so that the site opens without internet the next time. Nothing is fetched just to be kept, but for what the page asks (see src/offline.ts).
const HOLD = { assets: 40, data: 500, tiles: 400 };
/** With a saved copy at hand, a slow connection gets this long (ms). */
const PATIENCE = 6000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const store = (path) => (path.includes("/assets/") ? "assets" : "data");

async function save(name, key, answer) {
  const box = await caches.open(name);
  await box.put(key, answer);
  // The oldest go first.
  const keys = await box.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - HOLD[name]))) await box.delete(k);
}

/** The map's tiles are parts of one file, and a part cannot be kept as such: it goes in as a whole answer under its own name. */
const partKey = (url, range) => `${url.split("?")[0]}?part=${range}`;

async function savePart(url, range, res) {
  const headers = new Headers(res.headers);
  headers.delete("content-encoding");
  const box = await caches.open("tiles");
  // Parts of an older map do not fit those of a new one.
  const [first] = await box.keys();
  const was = first && (await box.match(first));
  if (was && was.headers.get("etag") !== headers.get("etag")) await caches.delete("tiles");
  await save("tiles", partKey(url, range), new Response(await res.arrayBuffer(), { status: 200, headers }));
}

/** From the internet, or what was kept if that fails or takes too long. */
async function fresh(e, kept, keep) {
  const { request } = e;
  const net = fetch(request).then((res) => {
    if (res.ok) e.waitUntil(keep(res.clone()).catch(() => {}));
    return res;
  });
  net.catch(() => {});
  const old = await kept();
  if (!old) return net;
  return Promise.race([net.then((r) => (r.ok ? r : old)), new Promise((done) => setTimeout(done, PATIENCE, old))]).catch(() => old);
}

self.addEventListener("fetch", (e) => {
  const { request } = e;
  const url = new URL(request.url);
  // Live buses and anything else from elsewhere stay as they are.
  if (request.method !== "GET" || url.origin !== location.origin) return;
  const range = request.headers.get("range");
  if (range) {
    const key = partKey(request.url, range);
    const kept = () => caches.match(key).then((r) => r && new Response(r.body, { status: 206, headers: r.headers }));
    return e.respondWith(fresh(e, kept, (res) => savePart(request.url, range, res)));
  }
  // The page is one and the same, whatever its address asks for.
  const key = request.mode === "navigate" ? new URL("./", registration.scope).href : request.url;
  const kept = () => caches.match(key, { ignoreVary: true });
  // Names of these change with what is in them.
  if (url.pathname.includes("/assets/")) return e.respondWith(kept().then((r) => r ?? fresh(e, async () => null, (res) => save("assets", key, res))));
  e.respondWith(fresh(e, kept, (res) => save("data", key, res)));
});

// What the page had loaded before this was at work. The browser has most of it at hand still.
self.addEventListener("message", (e) => {
  const { urls, parts } = e.data;
  const one = async (url, range) => {
    const key = range ? partKey(url, range) : url;
    if (await caches.match(key)) return;
    const res = await fetch(url, range ? { headers: { range } } : {});
    if (!res.ok) return;
    await (range ? savePart(url, range, res) : save(store(url), key, res));
  };
  // One after another, to leave the line to the page.
  e.waitUntil((async () => {
    for (const u of urls) await one(u).catch(() => {});
    for (const [u, r] of parts) await one(u, r).catch(() => {});
  })());
});
