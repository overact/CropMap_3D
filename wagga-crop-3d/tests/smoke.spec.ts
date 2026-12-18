import { expect, test } from "@playwright/test";

async function openPanelDetails(page: import("@playwright/test").Page, title: string) {
  const details = page.locator("details.wc-details").filter({ hasText: title }).first();
  if (!(await details.evaluate((el) => (el as HTMLDetailsElement).open))) {
    await details.locator("summary").click();
  }
}

test.describe("wagga-crop-3d smoke", () => {
  test("app loads with data and visible mandatory labels", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#app")).toBeVisible();
    // either the 3D canvas or the 2D fallback must render (never blank)
    const hasCanvas = await page.locator("#app canvas").count();
    const hasFallback = await page.locator("[data-testid=canvas-2d]").count();
    expect(hasCanvas + hasFallback).toBeGreaterThan(0);
    await expect(page.getByText("Thematic year: 2021")).toBeVisible();
    await expect(page.getByTestId("toggle-instances")).not.toBeChecked();
    await page.getByTestId("toggle-instances").check({ force: true });
    await page.waitForFunction(
      () => (window as unknown as { __waggaDebug?: { app: { crops: { instanceCount: number } } } }).__waggaDebug?.app.crops.instanceCount > 0,
      undefined,
      { timeout: 45_000 },
    );
    // height provenance disclaimer lives in the about panel
    await page.getByTestId("about-open").click();
    await expect(page.getByText("Fixed visual preset").first()).toBeVisible();
    await expect(page.getByText("Not field-measured").first()).toBeVisible();
    const terrainScale = page.getByTestId("terrain-vscale");
    await expect(terrainScale).toHaveAttribute("min", "5");
    await expect(terrainScale).toHaveAttribute("max", "15");
    await expect(terrainScale).toHaveValue("8");
  });

  test("initial camera composition is the full-map regional overview", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#app canvas")).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(() => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true, undefined, { timeout: 60_000 });
    const state = await page.evaluate(() => {
      const debug = (window as unknown as { __waggaDebug: { camera: { position: { toArray(): number[] } }; controls: { target: { toArray(): number[] } } } }).__waggaDebug;
      return {
        camera: debug.camera.position.toArray(),
        target: debug.controls.target.toArray(),
      };
    });
    // regional-overview: camera south of the AOI at 14 km, target near centre
    expect(state.camera[1]).toBeCloseTo(14000, -2);
    expect(state.target[0]).toBeCloseTo(0, -1);
    expect(state.target[2]).toBeCloseTo(-1500, -1);
  });

  test("camera presets stay above terrain and clear ridges", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#app canvas")).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(
      () => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true,
      undefined,
      { timeout: 60_000 },
    );
    for (const id of [
      "preset-overview",
      "preset-city",
      "preset-cropdiversity",
      "preset-field",
      "preset-closeup",
      "preset-qa",
    ]) {
      await page.getByTestId(id).click();
      await page.waitForFunction(
        () =>
          !(window as unknown as { __waggaDebug: { app: { presets: { isAnimating(): boolean } } } })
            .__waggaDebug.app.presets.isAnimating(),
        undefined,
        { timeout: 30_000 },
      );
      const clearance = await page.evaluate(() => {
        const d = window as unknown as {
          __waggaDebug: {
            camera: { position: { x: number; y: number; z: number } };
            controls: { target: { x: number; y: number; z: number } };
            app: {
              terrain: {
                object: { scale: { y: number } };
                sampleHeight(x: number, z: number): number | undefined;
              };
            };
          };
        };
        const cam = d.__waggaDebug.camera.position;
        const target = d.__waggaDebug.controls.target;
        const terrain = d.__waggaDebug.app.terrain;
        const groundAt = (x: number, z: number): number | null => {
          const h = terrain.sampleHeight(x, z);
          return h === undefined ? null : h * terrain.object.scale.y;
        };
        const camGround = groundAt(cam.x, cam.z);
        const targetGround = groundAt(target.x, target.z);
        let rayMin = Infinity;
        for (let i = 1; i <= 20; i += 1) {
          const t = i / 20;
          const x = cam.x + (target.x - cam.x) * t;
          const z = cam.z + (target.z - cam.z) * t;
          const ground = groundAt(x, z);
          if (ground === null) continue;
          const rayY = cam.y + (target.y - cam.y) * t;
          rayMin = Math.min(rayMin, rayY - ground);
        }
        return {
          camClearance: camGround === null ? null : cam.y - camGround,
          targetClearance: targetGround === null ? null : target.y - targetGround,
          rayMin,
        };
      });
      if (clearance.camClearance !== null) {
        expect(clearance.camClearance).toBeGreaterThan(0);
      }
      if (clearance.targetClearance !== null) {
        expect(clearance.targetClearance).toBeGreaterThan(0);
      }
      if (Number.isFinite(clearance.rayMin)) {
        expect(clearance.rayMin).toBeGreaterThan(0);
      }
    }
  });

  test("layer switches work", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#app canvas, [data-testid=canvas-2d]").first()).toBeVisible({ timeout: 30_000 });
    // styled radios: force-check to bypass the custom dot intercepting clicks
    await page.getByTestId("class-coarse").check({ force: true });
    await expect(page.locator(".wc-legend")).toBeVisible();
    await openPanelDetails(page, "More classification");
    await page.getByTestId("class-confidence").check({ force: true });
    await page.getByTestId("class-raw").check({ force: true });
    await page.getByTestId("base-hillshade").check({ force: true });
    await page.getByTestId("base-rgb").check({ force: true });
  });

  test("optional data loads lazily", async ({ page }) => {
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await page.goto("/");
    await page.waitForFunction(
      () => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true,
      undefined,
      { timeout: 60_000 },
    );
    // Field boundaries, hillshade and raw classes are opt-in views.
    expect(requests.some((url) => url.includes("fields_simplified.geojson"))).toBe(false);
    expect(requests.some((url) => url.includes("field_attributes.json"))).toBe(false);
    expect(requests.some((url) => url.includes("s2_rgb_hillshade_2021.webp"))).toBe(false);
    expect(requests.some((url) => url.includes("crop_class_raw_2021.png"))).toBe(false);

    await page.getByTestId("toggle-boundaries").check({ force: true });
    await page.waitForFunction(
      () =>
        (window as unknown as { __waggaDebug?: { app: { data: { fieldLayer: { isLoaded(): boolean } } } } })
          .__waggaDebug?.app.data.fieldLayer.isLoaded() === true,
      undefined,
      { timeout: 30_000 },
    );
    expect(requests.some((url) => url.includes("fields_simplified.geojson"))).toBe(true);

    await page.getByTestId("base-hillshade").check({ force: true });
    await page.waitForFunction(
      () =>
        performance
          .getEntriesByType("resource")
          .some((entry) => entry.name.includes("s2_rgb_hillshade_2021.webp")),
      undefined,
      { timeout: 30_000 },
    );
  });

  test("click panel returns provenance data", async ({ page }) => {
    await page.goto("/");
    const canvas = page.locator("#app canvas").first();
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(() => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true, undefined, { timeout: 60_000 });
    await canvas.click({ position: { x: 720, y: 450 } });
    await expect(page.locator(".wc-inspector")).toBeVisible();
    const text = await page.locator(".wc-inspector").innerText();
    expect(text).toContain("MGA55");
    expect(text).toContain("Fixed visual preset");
    expect(text).toContain("2021");
  });

  test("left drag rotates, right drag pans horizontally, and instance tiles load", async ({ page }) => {
    test.slow(); // 216k-instance stream saturates the main thread on slow runners
    await page.goto("/");
    const canvas = page.locator("#app canvas").first();
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(() => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true, undefined, { timeout: 60_000 });
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();
    const pose = async () => page.evaluate(() => {
      const debug = (window as unknown as { __waggaDebug: { camera: { position: { toArray(): number[] } }; controls: { target: { toArray(): number[] } } } }).__waggaDebug;
      return { camera: debug.camera.position.toArray(), target: debug.controls.target.toArray() };
    });
    const before = await pose();
    await page.mouse.move(box!.x + box!.width * 0.62, box!.y + box!.height * 0.48);
    await page.mouse.down({ button: "left" });
    await page.mouse.move(box!.x + box!.width * 0.70, box!.y + box!.height * 0.48, { steps: 8 });
    await page.mouse.up({ button: "left" });
    await page.waitForTimeout(300);
    const afterLeft = await pose();
    expect(afterLeft.camera[0]).not.toBeCloseTo(before.camera[0] ?? 0, 1);
    expect(afterLeft.target).toEqual(before.target);
    await expect(page.locator(".wc-inspector")).toBeHidden();

    await page.mouse.down({ button: "right" });
    await page.mouse.move(box!.x + box!.width * 0.74, box!.y + box!.height * 0.52, { steps: 8 });
    await page.mouse.up({ button: "right" });
    await page.waitForTimeout(300);
    const afterRight = await pose();
    expect(afterRight.target[0]).not.toBeCloseTo(afterLeft.target[0] ?? 0, 1);
    // Panning may raise the target over higher ground, but it must never
    // leave the look-at point below the vertically exaggerated terrain.
    const panTargetClearance = await page.evaluate(() => {
      const debug = (window as unknown as {
        __waggaDebug: {
          controls: { target: { x: number; y: number; z: number } };
          app: {
            terrain: {
              object: { scale: { y: number } };
              sampleHeight(x: number, z: number): number | undefined;
            };
          };
        };
      }).__waggaDebug;
      const target = debug.controls.target;
      const h = debug.app.terrain.sampleHeight(target.x, target.z);
      return h === undefined ? null : target.y - h * debug.app.terrain.object.scale.y;
    });
    if (panTargetClearance !== null) {
      expect(panTargetClearance).toBeGreaterThanOrEqual(0);
    }

    await page.getByTestId("toggle-instances").check({ force: true });
    await page.getByTestId("preset-field").click();
    await page.waitForFunction(() => {
      const app = (window as unknown as { __waggaDebug: { app: { crops: { instanceCount: number } } } }).__waggaDebug.app;
      return app.crops.instanceCount > 0;
    }, undefined, { timeout: 90_000 });
  });

  test("real crop close-up shows elevated clusters", async ({ page }) => {
    await page.goto("/");
    await page.waitForFunction(() => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true, undefined, { timeout: 60_000 });
    await page.getByTestId("preset-closeup").click();
    await page.waitForFunction(
      () => (window as unknown as { __waggaDebug?: { app: { crops: { instanceCount: number } } } }).__waggaDebug!.app.crops.instanceCount > 0,
      undefined,
      { timeout: 45_000 },
    );
    const state = await page.evaluate(() => {
      const debug = (window as unknown as { __waggaDebug: { app: { crops: { root: { visible: boolean }; instanceCount: number }; data: { classification: { getOverlayState(): { overlayOpacity: number } } } } } }).__waggaDebug;
      return {
        cropsVisible: debug.app.crops.root.visible,
        instances: debug.app.crops.instanceCount,
        overlayOpacity: debug.app.data.classification.getOverlayState().overlayOpacity,
        cropHeight: (document.querySelector('[data-testid=crop-exaggeration]') as HTMLInputElement | null)?.value,
        cropDensity: (document.querySelector('[data-testid=crop-density]') as HTMLInputElement | null)?.value,
        statusHeight: document.getElementById('wagga-status-bar')?.dataset.cropExaggeration,
      };
    });
    expect(state.cropsVisible).toBe(true);
    expect(state.instances).toBeGreaterThan(20);
    expect(state.overlayOpacity).toBe(0);
    expect(state.cropHeight).toBe('3.5');
    expect(state.cropDensity).toBe('0.7');
    expect(state.statusHeight).toBe('3.5');

    await page.getByTestId("preset-overview").click();
    await expect(page.getByTestId("crop-exaggeration")).toHaveValue("3");
    await expect(page.getByTestId("crop-density")).toHaveValue("1");
    // restored from the captured pre-closeup state (mask default 0.4)
    await expect(page.getByTestId("overlay-opacity")).toHaveValue("0.4");
    await expect(page.getByTestId("toggle-instances")).not.toBeChecked();
  });

  test("stylised crop catalogue shows seven distinct examples with scientific note", async ({ page }) => {
    await page.goto("/");
    await page.waitForFunction(() => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true);
    await page.getByTestId("preset-models").click();
    await expect(page.getByTestId("crop-showcase-note")).toBeVisible();
    const slots = await page.evaluate(() => {
      const scene = (window as unknown as { __waggaDebug: { scene: { getObjectByName(name: string): { visible: boolean; children: unknown[] } } } }).__waggaDebug.scene;
      const showcase = scene.getObjectByName("crop-model-showcase");
      return { visible: showcase.visible, count: showcase.children.length };
    });
    expect(slots).toEqual({ visible: true, count: 7 });
    await page.getByTestId("preset-overview").click();
    await expect(page.getByTestId("toggle-terrain")).toBeChecked();
    await expect(page.getByTestId("toggle-instances")).not.toBeChecked();
    await expect(page.getByTestId("crop-showcase-note")).toHaveCount(0);
  });

  test("per-class crop toggles work with tree default-off", async ({ page }) => {
    await page.goto("/");
    await page.waitForFunction(
      () => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true,
      undefined,
      { timeout: 60_000 },
    );
    // registry defaults: tree ships off, the other map classes ship on
    await openPanelDetails(page, "Crop display");
    await expect(page.getByTestId("crop-group-toggle-tree")).not.toBeChecked();
    await expect(page.getByTestId("crop-group-toggle-cereal")).toBeChecked();
    const treeToggle = page.getByTestId("crop-group-toggle-tree");
    await treeToggle.check({ force: true });
    await page.waitForFunction(
      () =>
        (window as unknown as {
          __waggaDebug?: { app: { crops: { isGroupEnabled(group: string): boolean } } };
        }).__waggaDebug?.app.crops.isGroupEnabled("tree") === true,
      undefined,
      { timeout: 15_000 },
    );
    await treeToggle.uncheck({ force: true });
    await page.waitForFunction(
      () =>
        (window as unknown as {
          __waggaDebug?: { app: { crops: { isGroupEnabled(group: string): boolean } } };
        }).__waggaDebug?.app.crops.isGroupEnabled("tree") === false,
      undefined,
      { timeout: 15_000 },
    );
  });

  test("instance budget holds at regional overview", async ({ page }) => {
    await page.goto("/");
    await page.waitForFunction(
      () => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true,
      undefined,
      { timeout: 60_000 },
    );
    await page.getByTestId("preset-overview").click();
    // Crop instances are opt-in (default OFF); enable them before checking
    // the AOI-wide instance budget.
    await page.getByTestId("toggle-instances").check({ force: true });
    await page.waitForFunction(
      () =>
        (window as unknown as { __waggaDebug?: { app: { crops: { instanceCount: number } } } })
          .__waggaDebug?.app.crops.instanceCount > 0,
      undefined,
      { timeout: 45_000 },
    );
    const stats = await page.evaluate(() => {
      const crops = (
        window as unknown as {
          __waggaDebug: { app: { crops: { instanceCount: number; loadedTileCount: number } } };
        }
      ).__waggaDebug.app.crops;
      return { instanceCount: crops.instanceCount, loadedTileCount: crops.loadedTileCount };
    });
    // Amendment 2025-08: clump cards are 8 tri, budget raised to 220k (§20).
    expect(stats.instanceCount).toBeLessThanOrEqual(220_000);
    expect(stats.loadedTileCount).toBeGreaterThan(0);
  });

  test("low-power mode works and forbids 5m tiles", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("#app canvas, [data-testid=canvas-2d]").first()).toBeVisible({ timeout: 30_000 });
    await page.getByTestId("profile-low").click();
    await page.getByTestId("preset-closeup").click();
    await page.waitForFunction(
      () => {
        const perf = (window as unknown as { __waggaPerf?: { lod05Loaded: number } }).__waggaPerf;
        const crops = (window as unknown as { __waggaDebug?: { app: { crops: { instanceCount: number; nearInstanceCount: number; allocatedNearCapacity: number } } } }).__waggaDebug?.app.crops;
        return perf?.lod05Loaded === 0 && (crops?.instanceCount ?? 0) > 0;
      },
      undefined,
      { timeout: 45_000 },
    );
    const cropStats = await page.evaluate(() => {
      const crops = (window as unknown as { __waggaDebug: { app: { crops: { nearInstanceCount: number; allocatedNearCapacity: number } } } }).__waggaDebug.app.crops;
      return { near: crops.nearInstanceCount, capacity: crops.allocatedNearCapacity };
    });
    expect(cropStats.near).toBeLessThanOrEqual(12_000);
    // AOI-wide dataset (amendment 2025-08): 55,361 records × 2 low-power blades
    // (tree records × 1) ≈ 109.7k instance-matrix slots ≈ 7 MB — the memory
    // bound the original 62,538 (31,269 × 2) encoded for the focus-area data.
    // AOI-wide "field of clumps" dataset (amendment 2025-08): ~216k records ×
    // 2 low-power blades (tree × 1) ≈ 428k instance-matrix slots.
    expect(cropStats.capacity).toBeLessThanOrEqual(440_000);
  });

  for (const [presetId, snapshotName] of [
    ["preset-overview", "view-regional-overview"],
    ["preset-cropdiversity", "view-crop-diversity"],
    ["preset-closeup", "view-crop-closeup"],
    ["preset-models", "view-crop-catalogue"],
  ] as const) {
    test(`screenshot acceptance: ${snapshotName}`, async ({ page }) => {
      await page.goto("/");
      await page.waitForFunction(
        () => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true,
        undefined,
        { timeout: 60_000 },
      );
      await page.getByTestId(presetId).click();
      if (presetId === "preset-models") {
        await expect(page.getByTestId("crop-showcase-note")).toBeVisible();
      } else {
        // Instances are opt-in; enable them for the crop-focused captures.
        await page.getByTestId("toggle-instances").check({ force: true });
        await page.waitForFunction(
          () =>
            (window as unknown as { __waggaDebug?: { app: { crops: { instanceCount: number } } } })
              .__waggaDebug?.app.crops.instanceCount > 0,
          undefined,
          { timeout: 45_000 },
        );
      }
      // Let the 1.5 s preset camera animation settle so baselines stay stable.
      await page.waitForTimeout(2_000);
      await expect(page).toHaveScreenshot(`${snapshotName}.png`, {
        maxDiffPixelRatio: 0.15,
        fullPage: false,
      });
    });
  }

  test("forced no-WebGL2 shows 2D fallback", async ({ page }) => {
    // emulate a browser without webgl2 by blocking the context creation
    await page.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type: string, ...rest: unknown[]) {
        if (type === "webgl2") return null;
        return orig.call(this, type, ...rest) as ReturnType<typeof HTMLCanvasElement.prototype.getContext>;
      } as typeof HTMLCanvasElement.prototype.getContext;
    });
    await page.goto("/");
    await expect(page.getByText("3D mode requires WebGL 2")).toBeVisible({ timeout: 30_000 });
    await expect(page.locator("[data-testid=canvas-2d]")).toBeVisible();
  });

  test("info column shows legend entries on the right", async ({ page }) => {
    await page.goto("/");
    await page.waitForFunction(
      () => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true,
      undefined,
      { timeout: 60_000 },
    );
    const column = page.getByTestId("info-column");
    await expect(column).toBeVisible();
    // the legend moved out of the left panel into the right info column
    const legend = column.locator(".wc-legend");
    await expect(legend).toBeVisible();
    const rowCount = await legend.locator(".wc-legend__row").count();
    expect(rowCount).toBeGreaterThanOrEqual(5);
  });

  test("hovering terrain shows class tooltip", async ({ page }) => {
    await page.goto("/");
    const canvas = page.locator("#app canvas").first();
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(
      () => (window as unknown as { __waggaReady?: boolean }).__waggaReady === true,
      undefined,
      { timeout: 60_000 },
    );
    // display classes are the default view; switch only when needed
    const displayRadio = page.getByTestId("class-display");
    if (!(await displayRadio.isChecked())) {
      await displayRadio.check({ force: true });
    }
    // the classification mask must be readable: overlay opacity ≥ 0.4 (default 0.4)
    const opacity = page.getByTestId("overlay-opacity");
    expect(Number(await opacity.inputValue())).toBeGreaterThanOrEqual(0.4);
    // wait for at least one terrain tile so the hover raycast can hit
    await page.waitForFunction(
      () =>
        ((window as unknown as { __waggaPerf?: { loadedTiles: number } }).__waggaPerf
          ?.loadedTiles ?? 0) > 0,
      undefined,
      { timeout: 30_000 },
    );
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();
    const tooltip = page.getByTestId("class-tooltip");
    // primary target: canvas centre; a few nearby fallbacks guard against a
    // NoData pixel / unloaded tile exactly at the centre
    const candidates: Array<[number, number]> = [
      [0.5, 0.5],
      [0.55, 0.55],
      [0.45, 0.55],
      [0.55, 0.45],
      [0.45, 0.45],
    ];
    let shown = false;
    for (const [fx, fy] of candidates) {
      await page.mouse.move(box!.x + box!.width * fx, box!.y + box!.height * fy, { steps: 4 });
      try {
        await expect(tooltip).toBeVisible({ timeout: 2_000 });
        shown = true;
        break;
      } catch {
        // fall through to the next candidate point
      }
    }
    expect(shown).toBe(true);
    const text = (await tooltip.innerText()).trim();
    expect(text.length).toBeGreaterThan(0);
  });
});
