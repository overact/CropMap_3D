import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
const errors = [];
const failed = [];
page.on("console", (msg) => {
  if (["error", "warning"].includes(msg.type())) errors.push(msg.text().slice(0, 200));
});
page.on("requestfailed", (req) => failed.push(`${req.failure()?.errorText} ${req.url()}`));
page.on("response", (res) => { if (res.status() >= 400) failed.push(`${res.status()} ${res.url()}`); });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });
await page.getByTestId("preset-overview").click();
await page.waitForTimeout(25000);
const state = await page.evaluate(() => {
  const terrain = window.__waggaDebug.app.terrain;
  const keys = [];
  terrain.object.traverse((o) => { if (o.isMesh && o.name) keys.push(o.name); });
  const overviewMeshes = keys.filter((k) => k.startsWith("overview40"));
  return {
    terrainMeshes: keys.length,
    overview: overviewMeshes.sort(),
    counts: { lod: keys.filter((k) => !k.startsWith("overview40")).length },
  };
});
console.log("FAILURES:", JSON.stringify(failed.slice(0, 10), null, 1));
console.log("ERRORS:", JSON.stringify(errors.slice(0, 10), null, 1));
console.log("OVERVIEW MESHES PRESENT:", JSON.stringify(state.overview));
console.log("total terrain meshes:", state.terrainMeshes);
await browser.close();
