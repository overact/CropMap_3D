import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });
await page.getByTestId("preset-overview").click();
await page.waitForTimeout(15000);
const state = await page.evaluate(() => {
  const t = window.__waggaDebug.app.terrain;
  const own = Object.getOwnPropertyNames(t);
  const nested = {};
  for (const key of own) {
    const v = t[key];
    if (v && typeof v === "object") {
      const names = Object.getOwnPropertyNames(v).slice(0, 30);
      nested[key] = names;
    }
  }
  return { own, nested };
});
console.log(JSON.stringify(state, null, 1));
await browser.close();
