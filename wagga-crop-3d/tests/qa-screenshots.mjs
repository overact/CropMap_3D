/* QA screenshot generator (goal section 22). Run from project root:
   node tests/qa-screenshots.mjs   (preview server must be running on :4173) */
import { chromium } from "@playwright/test";
import { mkdirSync } from "node:fs";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:4173";
const OUT = "tests/qa";

async function ready(page) {
  await page.goto(BASE);
  await page.waitForFunction(
    () => window.__waggaReady === true,
    undefined,
    { timeout: 90_000 },
  );
  await page.waitForTimeout(3500);
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome" });
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });

  await ready(page);
  await page.screenshot({ path: `${OUT}/regional_overview.png` });
  console.log("regional_overview done");

  await page.getByTestId("preset-city").click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${OUT}/city_farmland_transition.png` });
  console.log("city_farmland done");

  await page.getByTestId("preset-cropdiversity").click();
  await page.getByTestId("class-coarse").check({ force: true });
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/crop_classification.png` });
  console.log("crop_classification done");

  await page.getByTestId("class-coarse").check({ force: true }); // back to display view? keep coarse off
  await page.getByTestId("toggle-canopy").check({ force: true });
  await page.waitForFunction(() => window.__waggaDebug?.app?.canopy?.tileCount > 0, undefined, { timeout: 45_000 });
  await page.screenshot({ path: `${OUT}/crop_canopy.png` });
  console.log("crop_canopy done");

  await page.getByTestId("toggle-instances").check({ force: true });
  await page.getByTestId("preset-field").click();
  await page.waitForFunction(() => window.__waggaDebug?.app?.crops?.instanceCount > 0, undefined, { timeout: 45_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${OUT}/near_crop_models.png` });
  console.log("near_crop_models done");

  await page.getByTestId("preset-overview").click();
  await page.getByTestId("mode-field").check({ force: true });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: `${OUT}/raw_vs_field_mode.png` });
  console.log("raw_vs_field done");

  await page.getByTestId("profile-low").click();
  await page.waitForTimeout(3500);
  await page.screenshot({ path: `${OUT}/low_power_mode.png` });
  console.log("low_power done");

  // alignment QA overlay from data-prep
  await browser.close();
  console.log("all QA screenshots written to", OUT);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
