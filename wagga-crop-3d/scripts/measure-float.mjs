// Measure marker world Y vs terrain height at the same XZ — find the float bug.
import { chromium } from "playwright";

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });
await page.getByTestId("preset-overview").click();
await page.waitForFunction(() => window.__waggaDebug.app.crops.loadedTileCount >= 99, undefined, {
  timeout: 180_000,
});
await page.waitForTimeout(800);
const report = await page.evaluate(() => {
  const debug = window.__waggaDebug;
  const crops = debug.app.crops;
  const terrain = debug.app.terrain;  const out = { terrainScaleHint: null, samples: [] };
  const meshes = [];
  crops.root.traverse((obj) => {
    if (obj.isInstancedMesh && obj.count > 0 && !obj.name.includes("outline")) {
      meshes.push(obj);
    }
  });
  const m = new Array(16);
  for (const mesh of meshes.slice(0, 3)) {
    const arr = mesh.instanceMatrix.array;
    for (let i = 0; i < Math.min(4, mesh.count); i++) {
      const x = arr[i * 16 + 12];
      const y = arr[i * 16 + 13];
      const z = arr[i * 16 + 14];
      const h = terrain.sampleHeight(x, z);
      out.samples.push({
        name: mesh.name || mesh.type,
        x: Math.round(x),
        markerY: Math.round(y),
        terrainLocalH: h === undefined ? null : Math.round(h * 10) / 10,
        terrainX8: h === undefined ? null : Math.round(h * 8 * 10) / 10,
      });
    }
  }
  return out;
});
console.log(JSON.stringify(report, null, 1));
await browser.close();
