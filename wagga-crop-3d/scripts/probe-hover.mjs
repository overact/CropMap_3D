import { chromium } from "playwright";
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1393, height: 752 } });
await page.goto("http://127.0.0.1:4173/");
await page.waitForFunction(() => window.__waggaReady === true, undefined, { timeout: 60_000 });
// hover several points and read tooltip + highlight state
const box = await page.locator("#app canvas").first().boundingBox();
const results = [];
for (const [fx, fy] of [[0.5, 0.5], [0.45, 0.55], [0.55, 0.6], [0.5, 0.45], [0.4, 0.5]]) {
  await page.mouse.move(box.x + box.width * fx, box.y + box.height * fy, { steps: 3 });
  await page.waitForTimeout(400);
  const tip = await page.evaluate(() => {
    const t = document.querySelector('[data-testid=class-tooltip]');
    const hl = document.querySelector('[data-testid=boundary-highlight]');
    // the highlight must be a VISIBLE anchor backed by a rendered LineSegments
    const app = window.__waggaDebug?.app;
    const hlObj = app?.data?.boundaryHighlight?.object;
    const line = hlObj?.children?.[0];
    const highlightVisible = !!hl && hl.hidden === false;
    const highlightRendered =
      !!hlObj && hlObj.visible === true && line?.visible === true &&
      (line?.geometry?.getAttribute('position')?.count ?? 0) > 0;
    const text = t ? t.textContent : null;
    return {
      text: text ? text.slice(0, 90) : null,
      visible: t ? getComputedStyle(t).display !== 'none' && (text?.length ?? 0) > 0 : false,
      highlightVisible,
      highlightRendered,
      mode: hl ? hl.dataset.mode : null,
      areaLabel: text
        ? text.includes('Field:')
          ? 'Field'
          : text.includes('Class total:')
            ? 'Class total'
            : null
        : null,
    };
  });
  results.push({ fx, fy, ...tip });
}
console.log(JSON.stringify(results, null, 1));
// hard assertions
const allVisible = results.every((r) => r.visible && r.highlightVisible && r.highlightRendered);
const anyFieldLabel = results.some((r) => r.areaLabel === 'Field');
console.log(JSON.stringify({ allVisible, anyFieldLabel }));
await browser.close();
