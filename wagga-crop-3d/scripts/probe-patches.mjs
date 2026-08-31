import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });
// default camera should now be the regional overview
const s0 = await page.evaluate(() => ({
  cam: window.__waggaDebug.camera.position.toArray().map((v) => Math.round(v)),
  canopyTiles: window.__waggaDebug.app.canopy.tileCount,
  canopyVisible: window.__waggaDebug.app.canopy.root.visible,
}));
console.log("DEFAULT", JSON.stringify(s0));
await page.waitForTimeout(15000);
await page.screenshot({ path: "/tmp/probe-patches-overview.png" });
const s1 = await page.evaluate(() => ({
  canopyTiles: window.__waggaDebug.app.canopy.tileCount,
  instances: window.__waggaDebug.app.crops.instanceCount,
  status: document.getElementById("wagga-status-bar")?.textContent ?? "",
}));
console.log("LOADED", JSON.stringify(s1));
// close look: crop-diversity for patch detail
await page.getByTestId("preset-cropdiversity").click();
await page.waitForTimeout(4000);
await page.screenshot({ path: "/tmp/probe-patches-diversity.png" });
await browser.close();
