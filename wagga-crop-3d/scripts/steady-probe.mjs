import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });
await page.getByTestId("preset-overview").click();
await page.waitForFunction(() => window.__waggaDebug.app.crops.loadedTileCount >= 99, undefined, { timeout: 180_000 });
// long settle: let terrain overview blocks stream in
await page.waitForTimeout(20000);
await page.screenshot({ path: "/tmp/probe-overview-steady.png" });
const s = await page.evaluate(() => ({
  tiles: window.__waggaDebug.app.crops.loadedTileCount,
  instances: window.__waggaDebug.app.crops.instanceCount,
  statusBar: document.getElementById("wagga-status-bar")?.textContent ?? "",
}));
console.log("STEADY", JSON.stringify(s));
await browser.close();
