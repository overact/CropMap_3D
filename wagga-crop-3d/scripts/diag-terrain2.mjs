import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });
await page.getByTestId("preset-overview").click();
await page.waitForTimeout(20000);
const state = await page.evaluate(() => {
  const t = window.__waggaDebug.app.terrain;
  const dump = (m) => [...m.keys()].sort();
  return {
    blockStates: t.blockStates ? t.blockStates.size : "n/a",
    failed: t.failed ? dump(t.failed) : "n/a",
    pending: t.pending ? dump(t.pending) : "n/a",
    queueLen: t.queue ? t.queue.length : "n/a",
    queueSample: t.queue ? t.queue.slice(0, 8).map((q) => q.key ?? "?") : "n/a",
    meshes: (() => { const k = []; t.object.traverse((o) => { if (o.isMesh && o.name?.startsWith("overview40")) k.push(o.name); }); return k.sort(); })(),
  };
});
console.log(JSON.stringify(state, null, 1));
await browser.close();
