import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });
await page.getByTestId("preset-overview").click();
await page.waitForTimeout(20000);
const state = await page.evaluate(() => {
  const m = window.__waggaDebug.app.terrain.backend.manager;
  const dump = (x) => (x instanceof Map ? [...x.keys()].sort() : Array.isArray(x) ? x.map((q) => q.key ?? "?") : typeof x);
  return {
    blockStates: m.blockStates ? m.blockStates.size : dump(m.blockStates),
    failed: m.failed ? dump(m.failed) : "?",
    pending: m.pending ? dump(m.pending) : "?",
    queue: m.queue ? { len: m.queue.length, keys: m.queue.slice(0, 10).map((q) => q.key) } : "?",
    inflight: m.inflight,
  };
});
console.log(JSON.stringify(state, null, 1));
await browser.close();
