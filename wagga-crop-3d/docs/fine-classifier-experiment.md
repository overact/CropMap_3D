# Fine classifier experiment (Phase E — optional track)

**Status: NOT ENABLED in this build.** The required coarse demo is fully
functional without it. This document records why, per the gating rules of the
project goal (§10.4):

```text
minimum 50–100 independent labelled fields per displayed class   ✗ (0 available)
field-level macro-F1 >= 0.75                                     ✗ (no training possible)
major displayed class recall >= 0.65                             ✗
credible spatial holdout performance                             ✗
predicted probability >= 0.65 for displayed fine labels          ✗
```

## Label audit (details in `docs/fine-label-search.md`)

- ESA WorldCereal RDM: 266 public collections, 11 intersect Australia; the only
  AU crop-type polygon collection is **horticulture-only** and contains
  **0 features inside the AOI** (1 horticulture polygon within ±30 km).
- EWOC-VAL 2021 global set: 310 AU polygons, **0 within 30 km** of the AOI.
- ABARES CLUM/CLUM-COM (2021 nominal, 50 m): open (CC-BY 4.0) but a coarse
  land-use raster, not field-level crop type.
- NSW EO irrigated-crop polygons: irrigated extent only, CC BY-NC-ND.
- GRDC/Data Farming (2018–2021 wheat/barley/chickpea/lentil/canola ground
  truth) and UNE Riverina expert labels exist but are **not public**.
- CropHarvest AU subset: 2017 only, crop/non-crop, ~21 points in the 2° Wagga box.

## What would enable it (future work, priority order)

1. Public release or request (GRDC/Data Farming, UNE ARSC, Charles Sturt) of
   SE-Australia broadacre 2021 field labels; target ≥ 50–100 fields/class.
2. Expert annotation campaign of 300–600 paddocks on 2021 imagery.
3. Weaker proxies (CLUM 50 m, DEA Land Cover class 111) may support
   weakly-supervised experiments but cannot satisfy the display gates above.

Consequently:

- the viewer never shows wheat, barley, canola, pulses, or any fine class;
- winter cereals are **not** relabelled as wheat/barley;
- other temporary crops are **not** relabelled as canola;
- class ids 30+ remain reserved in the schema;
- `Google Satellite Embedding` 2021 features remain exported/reproducible
  (`data-prep/extract_alphaearth_features.py`) for the experiment once labels
  exist; spectral clusters, if ever shown, would live in a debug layer as
  `Spectral cluster A/B/C` only.
