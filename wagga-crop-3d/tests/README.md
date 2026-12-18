# Integration / smoke tests (Playwright)

UI contract used by the smoke tests — the integrated app must expose:

- root `#app` containing a `<canvas>` (3D) or the 2D fallback container
- control panel buttons/sliders with `data-testid`:
  - base view: `base-rgb`, `base-hillshade`
  - classification: `class-cropland`, `class-coarse`, `class-confidence`, `class-raw`
  - aggregation: `mode-field` (field/patch aggregation)
  - 3D toggles: `toggle-terrain`, `toggle-instances`, `toggle-boundaries`
  - per-class crop layers: `crop-group-toggle-<group>` for every
    `MAP_LAYER_GROUPS` entry (`cereal`, `broadleaf`, `grass`, `tree`)
  - profile: `profile-auto`, `profile-standard`, `profile-low`
  - sliders: `terrain-vscale`, `crop-exaggeration`, `overlay-opacity`,
    `crop-density`, `crop-marker-density`, `crop-marker-size`, `crop-color-intensity`
- legend container `.wc-legend` (inside the right info column, visible when a
  classification view is on)
- right info column `info-column` (hover readout `hover-readout` + legend)
- hover tooltip `class-tooltip` (visible while the cursor is over a
  classified terrain point)
- inspector container `.inspector` (populated after canvas click)
- performance readout `.perf` (fps/draw calls/triangles/tiles)
- visible static labels: "Thematic year: 2021", "Fixed visual preset",
  "Height source", "Boundary source", "Not field-measured"

Run: `npm run test:e2e` (starts vite preview automatically; requires the data
in public/data to be present — it is committed as part of the demo). Install
the pinned browser once with `npx playwright install chromium`.
