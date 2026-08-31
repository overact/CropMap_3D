// Reproduce the user's marker-invisible view: fresh load, no tile wait vs full wait,
// at the user's aspect ratio, plus a mid-altitude oblique.
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });

// Go to the regional overview EXPLICITLY (the initial camera is crop-diversity).
await page.getByTestId("preset-overview").click();

// T0: immediately after ready (approximates "user looks right away")
await page.waitForTimeout(1500);
await page.screenshot({ path: "/tmp/probe-overview-t0.png" });
const t0 = await page.evaluate(() => {
  const c = window.__waggaDebug.app.crops;
  return { tiles: c.loadedTileCount, instances: c.instanceCount, enabled: c.isEnabled };
});
console.log("T0", JSON.stringify(t0));

// T1: after all tiles installed
await page.waitForFunction(
  () => window.__waggaDebug.app.crops.loadedTileCount >= 99,
  undefined,
  { timeout: 180_000 },
);
await page.waitForTimeout(1000);
await page.screenshot({ path: "/tmp/probe-overview-t1-full.png" });
const t1 = await page.evaluate(() => {
  const c = window.__waggaDebug.app.crops;
  const camera = window.__waggaDebug.camera;
  return {
    tiles: c.loadedTileCount,
    instances: c.instanceCount,
    alt: camera.position.y,
    preset: window.__waggaDebug.app.presets?.getActivePresetName?.() ?? "unknown",
  };
});
console.log("T1", JSON.stringify(t1));

// T2: crop-diversity (1.5 km) at full load for a mid-altitude reference
await page.getByTestId("preset-cropdiversity").click();
await page.waitForTimeout(3000);
await page.screenshot({ path: "/tmp/probe-cityfarmland.png" });
const t2 = await page.evaluate(() => ({
  alt: window.__waggaDebug.camera.position.y,
  instances: window.__waggaDebug.app.crops.instanceCount,
}));
console.log("T2", JSON.stringify(t2));

await browser.close();
