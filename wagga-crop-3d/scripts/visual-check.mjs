// One-off visual sanity check for the crop visibility amendment (not a test).
import { chromium } from "playwright";

const VIEWS = [
  { id: "regional-overview", testid: "preset-overview" },
  { id: "crop-diversity", testid: "preset-cropdiversity" },
  { id: "crop-closeup", testid: "preset-closeup" },
  { id: "catalogue", testid: "preset-models" },
];

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });
// Wait for the whole AOI-wide instance set to install (99 tiles) so screenshots
// capture the steady state, not a partial load.
await page.waitForFunction(
  () => {
    const crops = window.__waggaDebug.app.crops;
    return crops.loadedTileCount >= 99 && crops.instanceCount > 10000;
  },
  undefined,
  { timeout: 120_000 },
);
const stats = await page.evaluate(() => {
  const app = window.__waggaDebug.app;
  return {
    instanceCount: app.crops.instanceCount,
    loadedTileCount: app.crops.loadedTileCount,
    treeEnabled: app.crops.isGroupEnabled("tree"),
  };
});
console.log("STATS", JSON.stringify(stats));
for (const view of VIEWS) {
  await page.getByTestId(view.testid).click();
  await page.waitForTimeout(2500);
  const path = `/tmp/cropmap-view-${view.id}.png`;
  await page.screenshot({ path });
  const state = await page.evaluate(() => ({
    instanceCount: window.__waggaDebug.app.crops.instanceCount,
    statusBar: document.getElementById("wagga-status-bar")?.textContent ?? "",
  }));
  console.log(`SHOT ${view.id} instanceCount=${state.instanceCount} status="${state.statusBar}" -> ${path}`);
}
await browser.close();
