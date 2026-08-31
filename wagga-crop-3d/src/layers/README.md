# Data / overlay / UI subsystem

`createDataLayer(ctx)` wires the whole non-terrain stack of the viewer:
global textures, the classification overlay (shader + 2D compositor), the
optional field layer, click picking with the full point inspector, the render
profile manager (AUTO / STANDARD / LOW_POWER with persistence) and the whole
vanilla-HTML UI (control panel, legend, inspector, about dialog, perf
readout, status bar).

## Usage

```ts
import * as THREE from 'three';
import { App } from './app/App';
import { createDataLayer } from './layers';
import { detectWebGL2, detectDeviceProfile } from './capabilities/CapabilityDetector';

const container = document.querySelector<HTMLElement>('#app')!;
const capability = detectWebGL2();

// 1) No WebGL 2 → functional 2D fallback (same data, same inspector).
if (!capability.webgl2) {
  const { mountFallback2D } = await import('./app/Fallback2D');
  mountFallback2D({ container });
} else {
  // 2) 3D app (renderer/scene/camera exist, terrain group owned elsewhere).
  const app = new App({ container, profile: detectDeviceProfile(capability) });
  app.start();

  const data = createDataLayer({
    container,
    scene: app.scene,
    camera: app.camera,
    renderer: app.renderer,
    terrainGroup: terrainGroup,        // THREE.Group of terrain meshes
    baseElevation: 175,                // from terrain/terrain_manifest.json
    sampleHeight: (easting, northing) => terrainSampler(easting, northing), // m AHD
    initial: { baseView: 'rgb', view: 'display', cropExaggeration: 2, overlayOpacity: 0.85 },
  });

  // 3) Apply the ready-made overlay material to every terrain mesh:
  data.overlayMaterial.then((material) => {
    terrainGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.material = material;
    });
  });

  // 4) Terrain LOD gate + renderer settings from the render profile:
  data.profileManager.onChange((state) => {
    // state.gates.lod05 === false in LOW_POWER — never build/keep lod05.
    app.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, state.dprCap),
    );
    // state.materialVariant === 'precomposed-basic' in LOW_POWER → swap the
    // overlay shader for a precomposed base texture if desired.
  });
  data.setRenderProfile('LOW_POWER'); // manual override (persisted)

  // 5) Feed the performance readout from the render loop:
  setInterval(() => {
    data.ui.setPerformance({
      fps: measuredFps,
      drawCalls: app.renderer.info.render.calls,
      triangles: app.renderer.info.render.triangles,
      loadedTiles: loadedTileCount,
    });
  }, 1000);

  // 6) App-facing UI events (terrain scale, exaggeration, layer toggles):
  data.ui.on('terrainScale', (scale) => terrainLayer.setVerticalScale(scale));
  data.ui.on('cropExaggeration', (scale) => cropLayer.setExaggeration(scale));
  data.ui.on('toggleTerrain', (visible) => (terrainGroup.visible = visible));

  // Teardown:
  // data.dispose();
}
```

## What the returned object contains

| Member             | Type / purpose                                                            |
| ------------------ | ------------------------------------------------------------------------- |
| `textures`         | `GlobalTextureManager` — `rgb` / `hillshade` / `thematic` / `raw` texture promises + `thematicImageData` (CPU decode, no GPU readback). |
| `classification`   | `ClassificationLayer` — `setView('cropland' \| 'coarse' \| 'confidence' \| 'raw' \| 'display')`, `getLegend()`, overlay opacity / confidence modulation, field-patch toggle. |
| `overlayMaterial`  | Promise of the ShaderMaterial for terrain meshes (base RGB / RGB+hillshade uniform switch, LUT overlay, fog-aware). Helpers: `setOverlayBaseView`, `setOverlayViewMode`, `setOverlayOpacity`, … |
| `fieldIndex`       | Promise of the bbox grid index over `fields_simplified.geojson` (empty when the file 404s). |
| `fieldLayer`       | Optional field boundary / patch-mode layer (needs `ctx.scene`).            |
| `picking`          | `PickingController` — raycast on click, assembles `CoordQueryResultFull` (local → EPSG:7855 → WGS84 → thematic + field + heights + mandatory labels). |
| `ui`               | Control panel + legend + inspector + about + perf readout; `ui.on(...)` for App-facing events. |
| `profileManager`   | AUTO/STANDARD/LOW_POWER; LOW_POWER gates `lod05`, caps DPR at 1.0 (STANDARD 1.5), switches material variant; manual override persists in `localStorage`. |
| `setRenderProfile` | Manual override entry point.                                               |
| `dispose`          | Releases everything (UI, listeners, GPU textures, geometries).             |

## Data contract

See `docs/data-formats.md`. Key invariants implemented here:

- AOI: west 529000, south 6109000, east 554000, north 6134000 (EPSG:7855),
  2500 × 2500 px at 10 m; pixel (0,0) = NW corner.
- Thematic RGBA: R display class, G confidence 0–100, B WorldCover id,
  A flags (bit0 = raw temporary-crop detection); NoColorSpace + NEAREST.
- Class colour LUT: 256×1 DataTexture, distinct colours for ids
  1–7, 10, 20–23 (24 and 30+ reserved but present).
- Mandatory labels are included verbatim in every inspector result and the
  about panel.
