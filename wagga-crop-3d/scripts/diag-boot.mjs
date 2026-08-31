import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
const errors = [];
page.on("pageerror", (err) => errors.push("PAGEERROR: " + String(err).slice(0, 300)));
page.on("console", (msg) => { if (msg.type() === "error") errors.push("CONSOLE: " + msg.text().slice(0, 300)); });
await page.goto("http://127.0.0.1:4173/");
await page.waitForTimeout(8000);
const dom = await page.evaluate(() => ({
  appChildren: document.getElementById("app")?.children.length ?? -1,
  bodyText: document.body.innerText.slice(0, 120),
  hasReady: window.__waggaReady === true,
}));
console.log("ERRORS:", JSON.stringify(errors.slice(0, 8), null, 1));
console.log("DOM:", JSON.stringify(dom));
await browser.close();
