# Fine-Label Search: Australian Field-Level Crop-Type Reference Data for the Wagga 2021 Classifier

**Project:** wagga-crop-3d (Wagga Wagga NSW, Australia; 25 km × 25 km AOI NE of the city)
**AOI bbox (from project spec):** `147.3184288, -35.1615050, 147.5912996, -34.9350503`
**Target year:** 2021 · **Priority classes:** wheat, barley, canola/rapeseed, maize/summer crops, pulses, pasture/fallow
**Report date:** 2026-08-28 · **Method:** read-only web research + direct API/download verification (no project code touched)

---

## 1. Executive summary

**Is Phase E viable from open data alone? No.** After a thorough search — including direct queries against the ESA WorldCereal RDM API, Data.NSW, Data.gov.au, Zenodo, HuggingFace, and the primary literature — **there is no publicly downloadable dataset of field-level (paddock-level) crop-type labels for the AOI, for the Riverina, or for NSW broadacre cropping in 2021.** The few Australian field-level reference datasets that exist in global repositories either (a) cover only horticulture commodities (not wheat/barley/canola/pulses), (b) cover 2017 at crop/non-crop level, or (c) are held confidentially by research groups (GRDC/Data Farming, UNE, UQ).

**Verified hard numbers** (all computed by actually downloading and intersecting the data against the project AOI bbox on 2026-08-28):

- ESA WorldCereal RDM contains **266 public collections**; only **11** intersect Australia. The only Australian crop-type *polygon* collection, `2021_aus_clumcom_poly_110` (3,594 polygons), is a harmonization of ABARES "Catchment Scale Land Use of Australia – Commodities" and contains **only horticulture** (olives, mangoes, grapes, avocado, citrus, truffles…). **NSW has 149 of these polygons; the AOI contains 0; a ±30 km box around the AOI contains 1 (a horticultural grove).**
- The WorldCereal 2021 global validation set (`2021_glo_ewocval_poly_111`, 6,412 polygons) contains **310 Australian polygons** — sugar cane (QLD), maize/cereals (QLD/NSW north), and a canola (rapeseed) cluster in South Australia (~139°E, 35°S) — and **0 within 30 km of the AOI.**
- CropHarvest (global point dataset) contains **868 Australian features, all from 2017, at crop/non-crop level** (829 GeoWiki-LandCover-2017 + 39 croplands); ~21 fall within a 2° box containing Wagga, but they are 0.5°-grid points with no crop type and the wrong year.
- The closest published NSW crop-classification labels (Riverina perennial crops, MDB winter crops) are **not publicly released**.

**How many labelled fields could realistically be obtained in/near the AOI for 2021?**

| Route | Realistic yield | Effort / risk |
|---|---|---|
| Open download (any source) | **0 crop-typed paddocks** | — |
| Weak masks (CLUM 50 m, DEA Land Cover 2021, WorldCereal active cropland) | Full-AOI cropland/non-crop mask, **no crop type** | ~1 day integration; CC BY |
| Requests to GRDC/Data Farming, UNE ARSC, NSW DPI, Charles Sturt Univ. | 0 – a few hundred points if a partner cooperates | weeks–months; no guarantee |
| **Expert photo-interpretation annotation campaign** (Sentinel-2 2021 + VHR basemap, paddock polygons from boundary priors) | **300 – 800 paddocks** in the AOI (typical paddock 40–200 ha) | ~3–5 expert-days; the only credible route to a trained 2021 classifier |

**Bottom line for Phase E:** drop the assumption that fine labels can be downloaded. The recommended design is: weak cropland masks (CC BY data) + paddock-boundary priors (FTW Global / AI4Boundaries-style) + a small expert-annotated set (300–600 fields) + Google Satellite Embedding (AlphaEarth) features, which Google's own tutorials demonstrate for crop-type mapping with few labels (§12).

---

## 2. Verification method (so results are reproducible)

Claims below marked **[verified]** were checked by executing real queries/downloads during this research:

- **WorldCereal RDM:** queried `https://ewoc-rdm-api.iiasa.ac.at/collections` (266 public collections) and `/collections/search?Bbox=...` with the Australia bbox `(112,-44,154,-10)`, the Wagga bbox `(147.0,-35.9,148.2,-34.6)`, and a 2021 validity-time filter; downloaded the GeoParquet samples of both 2021 collections and intersected geometries with the AOI bbox using shapely. Crop codes decoded with the official legend CSV (`WorldCereal_LC_CT_legend_latest.csv` on VITO artifactory).
- **CropHarvest:** downloaded `labels.geojson` (Zenodo record 6855066, 65 MB) and filtered for Australia by coordinate.
- **Data.NSW:** queried the CKAN API (`package_show`) for license IDs.
- **ABARES/DAFF, DEA, Google, FTW, EuroCrops, GRDC:** read official product pages / papers at the URLs cited.
- Everything else is explicitly marked as *not verified* where applicable.

Reproduction commands are in §14.

---

## 3. Master table of sources

| # | Provider | Dataset | Years | Geography | Classes | Label type | License | Access | Verdict for Wagga 2021 training |
|---|---|---|---|---|---|---|---|---|---|
| S1 | ESA WorldCereal / IIASA / VITO | RDM `2021_aus_clumcom_poly_110` (from ABARES CLUM-COM) | 2021 (validity 2021-01-31) | Australia (scatter) | Horticulture commodities only (olive, mango, grapes, avocado, citrus, truffle…) | **Polygons** (3,594) | CC BY (per-collection metadata; source ABARES CC BY 4.0) | RDM API / UI / GeoParquet download | **Unusable** – 0 features in AOI; no broadacre crops |
| S2 | ESA WorldCereal | RDM `2021_glo_ewocval_poly_111` | 2021 | Global (310 feats in AU) | cereals/maize/sugar cane/rapeseed/soy/sunflower/grapes | Polygons (photo-interpreted) | CC BY 4.0 (Zenodo snapshot) | RDM API / Zenodo | **Unusable locally**; distant-domain canola cluster in SA only |
| S3 | ABARES (DAFF) | Catchment Scale Land Use of Australia + Commodities (CLUM / CLUM-COM), update Dec 2023 (v2, June 2024) | mapping dates 2008–2023; nominal 2021 | All Australia | Land-use classes incl. "Cropping"; commodities for horticulture | 50 m raster (+ horticulture commodity polygons) | **CC BY 4.0**, DOI 10.25814/2w2p-ph98 | agriculture.gov.au download page | **Best open weak mask**; not field-level crop type |
| S4 | NSW Gov (DCCEEW) | Earth Observation – Irrigated Crop Areas (summer + winter) | 1987–present | Selected NSW catchments | "Irrigated crop" extent (summer/winter), **no species** | Polygons (~1 ha delineation) | **CC BY-NC-ND 4.0** | Data.NSW (SEED) | Marginal – irrigated fields only; NC-ND restriction |
| S5 | NSW Gov (DCCEEW) | NSW Land Use and Land Use Change | periodic | NSW | Cropping / horticulture / pasture / plantations | Vector land-use map | CC BY | Data.NSW (SEED) | Weak mask only; coarse, dated |
| S6 | ABS | 2020–21 Agricultural Census / Agricultural Commodities small-area (SA2) | 2020–21 | Australia (SA2) | Crop areas/production by commodity | **Aggregates**, no fields | CC BY 4.0 | abs.gov.au | Area priors only |
| S7 | DCCEEW (Nat. Water Grid) | NWGA Irrigation District Land-Use Activities | snapshot | Irrigation districts (incl. western Riverina) | Irrigated activity classes (e.g. oilseeds) | Polygons (district-scale) | CC BY (check layer metadata) | ArcGIS REST MapServer | Marginal – irrigation districts ~100 km W of AOI |
| S8 | GRDC / UQ (Potgieter et al.) | "Beyond the paddock" ground truth (Data Farming polygons) | 2018–2021 | Australian Grain Belt incl. SE Australia | wheat, barley, chickpea, lentil/faba, canola, sorghum | Field polygons + crop records | **Not public** (industry partner) | GRDC paper PDF only; request via GRDC/Data Farming | **Potentially the best 2021 labels – but gated** |
| S9 | UNE (Brinkhoff et al. 2020) | Riverina perennial-crop classification labels | 2018–19 | Riverina (Leeton/Griffith, ~6,200 km²) | 9 perennial crops + annual/forest/other | 2,005 → 1,386 points + 341 validation segments | **Not published** | Paper only (MDPI) | Not released; contact UNE ARSC |
| S10 | UQ (Al-Shammari et al. 2024) | MDB major winter-crop labels | 2016–2020 seasons (5 seasons) | Murray–Darling Basin | cereals (wheat+) and canola | 306 samples from harvester yield maps | **Confidential** (stated in paper) | Paper only (ScienceDirect) | Not available |
| S11 | CSIRO / DAS | Graincast™ / CropID (wheat, barley, canola); CSIRO ePaddocks™ v2 | historical | National | crop ID + paddock boundaries | Field polygons | **Commercial** (licensed to Digital Agriculture Services, 2020) | agdatashop.csiro.au / DAS | Paid route only |
| S12 | NASA Harvest / GeoWiki | CropHarvest (AU subset) | 2017 only | Global; 868 AU points | crop / non-crop (no crop type for AU) | Points/small polygons | CC BY-SA 4.0 (per-source licenses vary) | Zenodo 6855066 + GitHub | Verified count; wrong year & label level |
| S13 | Kerner Lab / Source Cooperative | Fields of the World (FTW) | benchmark: n/a; **Global FTW: 2024–2025** | 24 countries (no AU in benchmark); global product covers AU | **field boundaries only** (no crop type) | Polygons + confidence | see Source Cooperative page (verify before use) | source.coop / FTW Explorer | **Useful boundary prior** for the AOI (paddocks persist across years), not crop labels |
| S14 | Geoscience Australia | DEA Land Cover (Landsat) | 1988–present (annual) | All Australia | Level 3 class **111 = Cultivated Terrestrial Vegetation** (+Lifeform etc.) | 30 m raster | **CC BY 4.0** | data.dea.ga.gov.au (S3, no sign-in) | Open weak cropland mask for 2021 |
| S15 | Google | Satellite Embedding (AlphaEarth) `GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL` | 2017–present | Global | 64-D embeddings (not labels) | raster | Google terms | Earth Engine catalog | **Existence + tutorials confirmed** (§12) |

---

## 4. S1 — ESA WorldCereal Reference Data Module (RDM)

- **What it is.** A curated, harmonized, global repository of land-cover/crop-type reference data for training and validating WorldCereal models. Public data needs no login. Overview: <https://esa-worldcereal.org/en/reference-data>; documentation: <https://worldcereal.github.io/worldcereal-documentation/rdm/explore.html>; UI: <https://rdm.esa-worldcereal.org/map>; official citation: Karanam et al. 2024, DOI 10.60566/80p50-6z433.
- **Access [verified].** REST API base `https://ewoc-rdm-api.iiasa.ac.at`; collection list at `/collections` (266 public collections on 2026-08-28); spatial/temporal/crop search at `/collections/search?Bbox=W&Bbox=S&Bbox=E&Bbox=N&ValidityTime.Start=...&ValidityTime.End=...&EwocCodes=...`; per-collection GeoParquet download URL via `/collections/{id}/download`; per-collection crop statistics via `/collections/{id}/items/codestats`. Collection naming convention: `(year)_(country/region)_(identifier)_(point|poly)_(100|110|111)` where 110 = land cover + crop type. Official demo notebook: <https://github.com/WorldCereal/worldcereal-classification/blob/main/notebooks/worldcereal_RDM_demo.ipynb>.
- **Does it contain Australian labels? [verified]** Yes, but minimal and wrong-in-kind. Of 266 public collections, 11 intersect Australia; 6 are the Australian `clumcom` series:

| Collection | Features | Type | Notes |
|---|---|---|---|
| `2018_aus_clumcom_poly_110` | 90 | polygon | horticulture |
| `2019_aus_clumcom_poly_110` | 729 | polygon | horticulture |
| `2020_aus_clumcom_poly_110` | 2,456 | polygon | horticulture |
| **`2021_aus_clumcom_poly_110`** | **3,594** | polygon | **horticulture only** |
| `2022_aus_clumcom_poly_110` | 3,998 | polygon | horticulture |
| `2023_aus_clumcom_poly_110` | 5,448 | polygon | horticulture |

- **2021 collection content [verified]** (decoded from official legend): olive 920, mangoes 359, grapes 347, avocado 209, citrus 110, truffle 98, pineapples 52, bananas 25, sorghum 20, macadamia 9, cherry 6, strawberries 2, lucerne 1, roses 1, apples 1. All `irrigation_status = 0`. **State counts: Qld 1,748; WA 639; Tas 422; SA 262; NT 198; Vic 175; NSW 149; ACT 1.** NSW's 149 = olives 122, truffles 20, mangoes 7.
- **AOI check [verified]:** intersecting `2021_aus_clumcom_poly_110` with the project AOI bbox `147.3184,-35.1615,147.5913,-34.9351` → **0 features**; a ±30 km box around the AOI → **1 feature** (horticultural grove). **No wheat/barley/canola/maize/pulse/pasture labels exist anywhere in this collection.**
- **2021 global validation set [verified]:** `2021_glo_ewocval_poly_111` (6,412 polygons, photo-interpreted from very-high-resolution imagery) contains **310 Australian features** — concentrated in QLD (sugar cane, maize) and one cluster of rapeseed/canola in South Australia near (138.5–139.3°E, 34.4–35.2°S). **0 features within 30 km of the AOI.**
- **Years covered:** CLUM-COM series 2018–2023; no dedicated Australian crop-type collection exists for any year.
- **License / attribution [verified]:** per-collection metadata for `2021_aus_clumcom_poly_110` states `License:TypeOfLicense = CC_BY` with required citation "ABARES 2024, Catchment Scale Land Use of Australia – Commodities – Update December 2023…". The Zenodo snapshot of the open RDM repository is CC BY 4.0: <https://zenodo.org/records/7593734> (DOI 10.5281/zenodo.7593734); extended update: <https://zenodo.org/records/17288873> (no Australian files in that record's file list — the AU data is served via the RDM API instead).
- **SPIDER / Geo-Wiki:** the RDM itself is the IIASA/VITO service above. SPIDER (ESA) hosts WorldCereal products rather than the reference-data downloads; no Australian reference collection was found on any WorldCereal surface. (Claim limited to what was searched.)
- **Context:** the WorldCereal ESSD paper states rainfed samples were "primarily collected from Europe, northern Africa, India, **Australia**, and Argentina" — but those were used for the *irrigation* module, not crop type (<https://essd.copernicus.org/articles/15/5491/2023/>).
- **Usability verdict: not usable.** Zero broadacre labels, zero AOI coverage. The underlying source (ABARES CLUM-COM, S3) is more useful downloaded directly.

## 5. S3 — ABARES Catchment Scale Land Use of Australia (+ Commodities)

- **Product pages:** <https://www.agriculture.gov.au/abares/aclump/land-use/catchment-scale-land-use-and-commodities-update-2023> and download page <https://www.agriculture.gov.au/abares/aclump/land-use/data-download>; also on data.gov.au: <https://www.data.gov.au/data/dataset/catchment-scale-land-use-of-australia-and-commodities-update-december-2023>.
- **Format:** seamless national **50 m GeoTIFF raster** (ACLUMP Australian Land Use and Management Classification, 8 classes primary → tertiary incl. "Cropping"), plus supporting datasets (mapping date, mapping scale). The "Commodities" component adds polygon features for mapped **commodities, currently dominated by horticulture** (consistent with what WorldCereal harmonized into the RDM, S1).
- **Vintage:** update December 2023 (version 2, June 2024). Per the official page [verified]: mapping dates range **2008–2023**, scale 1:5,000–1:250,000, "produced by combining land tenure and other types of land use information, fine-scale satellite data and information collected in the field". The 2021-nominal layer therefore mixes vintages; a Dec 2020 update (published Feb 2021, CC BY 4.0) also exists: <https://www.data.gov.au/data/dataset/clum-dec2020>. A modelled "Land use of Australia 2010–11 to 2020–21" product (coarser, modelled, CC BY 4.0) also exists: <https://data.gov.au/data/dataset/land-use-of-australia-2010-11-to-2020-21>.
- **License:** **CC BY 4.0** [verified on product page], suggested citation "ABARES 2024, Catchment Scale Land Use of Australia – Update December 2023 version 2, ABARES, Canberra, June, CC BY 4.0, DOI: 10.25814/2w2p-ph98".
- **Usability verdict: download this first.** It is the only open, Australia-wide, ~50 m layer that will separate **cropping vs pasture vs other** across the AOI for a 2021-nominal map. It is a *land-use* product: it will not tell wheat from barley from canola. Use as weak label / sampling mask / negative-mining source. (Pixel-level coverage of the AOI by the "Cropping" class is expected — the district is prime dryland cropping — but was not raster-verified here.)

## 6. S4/S5 — NSW Government open data (Data.NSW / SEED)

- **Earth Observation – Irrigated Crop Areas** [verified metadata via CKAN]: <https://www.data.nsw.gov.au/data/en/dataset/earth-observation-irrigated-crop-areas>. Timeseries of EO-derived (Landsat 30 m; Sentinel-2 10 m) irrigated crop polygons, summer and winter components, 1987–present, for selected catchments (western/central NSW incl. the Murrumbidgee — confirm exact AOI overlap on download). Winter variant: <https://www.data.nsw.gov.au/data/dataset/1-569d84e35a62459ca26d5d7eb2166c9f>. **License: CC BY-NC-ND 4.0** [verified]. Classes are "irrigated crop area", **not species**; delineation ≈ hectare level.
  - *Caveat:* ND (no-derivatives) is legally awkward for model training/redistribution of derived maps. For a research project, internal experimentation is low-risk, but the map products of Phase E should not redistribute this layer; prefer to keep it out of the training set if any redistribution is planned.
- **NSW Land Use and Land Use Change** [verified]: <https://data.nsw.gov.au/data/dataset/nsw-land-use>. Statewide land-use vector (cropping, horticulture, pasture, plantations). **License: CC BY** [verified]. Coarse and periodically updated — weak mask only.
- **Other NSW DPI holdings:** the DPI Information Asset Register contains research/field-trial datasets but no statewide open field-level crop-type polygons (checked via <https://data.iar.dpi.nsw.gov.au>). No open NSW equivalent of Queensland's crop-mapping program (cf. <https://www.qld.gov.au/environment/land/management/mapping/statewide-monitoring/crops>) was found.
- **Usability verdict:** marginal. The irrigated-crop layer is the only NSW field-ish crop polygon dataset, but (a) irrigated fields are a small minority in the dryland AOI, (b) it has no crop species, and (c) NC-ND licensing.

## 7. S6 — ABS 2020–21 Agricultural Census (small-area statistics)

- **What:** Agricultural Commodities, Australia 2020–21 and small-area (SA2) releases: crop area/production by commodity at Statistical Area Level 2 (<https://www.abs.gov.au/methodologies/agricultural-commodities-australia-methodology/2020-21>; release plan: <https://www.abs.gov.au/statistics/research/2020-21-agricultural-census-topics-and-data-release-plan>). Newer "Broadacre Crops" releases combine administrative levy data with satellite crop mapping (<https://www.abs.gov.au/statistics/industry/agriculture/australian-agriculture-broadacre-crops/2022-23>). License: CC BY 4.0.
- **Usability verdict:** no field labels. Useful only as **area priors** for calibrating a classifier (e.g., expected wheat:barley:canola:pulse areas for the SA2(s) covering the AOI).

## 8. S7 — National Water Grid irrigation land-use layer

- **What [verified schema]:** `NWGA Irrigation Data / Irrigation District LandUse Activities` ArcGIS MapServer (<https://gis.environment.gov.au/gispub/rest/services/water/NWGA_Irrigation_Data/MapServer>) — polygons with fields `IRRIGATION_ACT`, `NAME`, `STATE`, `QUALITY`, `DATASOURCE`, describing agricultural production activity in irrigation districts (e.g., irrigated oilseeds/crops). Concentrated in established irrigation districts (Coleambally/MIA etc., ~100+ km west/northwest of the AOI).
- **Usability verdict:** marginal context only; not the AOI, not dryland, activity-level classes. Check per-layer license metadata before any use.

## 9. S8–S11 — The labels that actually exist but are gated (GRDC / university / commercial)

This is the most important section for Phase E expectations: **field-level broadacre crop labels for 2021 south-east NSW exist in the ecosystem but are not open.**

- **S8 — GRDC "Beyond the paddock: Remote mapping of grain crop type and phenology" (Potgieter, Feb 2022).** Uses Sentinel-2 time series + historic **Data Farming field polygons** + ground-truth crop records covering **2018–2021**, with classes incl. **wheat, barley, chickpea, lentil/faba bean, canola, sorghum** across Australian Grain Belt regions. Paper: <https://grdc.com.au/__data/assets/pdf_file/0018/572310/Paper-Potgieter-Andries-February-2022.pdf>. No public download of the label set was found; delivery was via project partners. **Recommended outreach target #1** (GRDC / Data Farming).
- **S9 — UNE Riverina labels (Brinkhoff, Vardanega, Robson 2020, *Remote Sensing* 12(1):96).** ~6,200 km² of the Riverina (Leeton/Griffith), Sentinel-1+2, 12 classes (9 perennial crops + annual/forest/other); 2,005 expert points → 1,386 after filtering; 341 validation segments. Paper: <https://www.mdpi.com/2072-4292/12/1/96> (OA); UNE repository: <https://rune.une.edu.au/web/handle/1959.11/28304>. **No public label archive found** [verified by page inspection]. Perennial-crop focus; the "Annual" class lumps wheat/canola. UNE's Applied Agricultural Remote Sensing Centre also runs Riverina rice monitoring (Sentinel-1/2) — potential rice label source and collaboration route: <https://www.une.edu.au/about-une/faculty-of-science-agriculture-business-and-law/school-of-science-and-technology/research/applied-agricultural-remote-sensing-centre/collaborative-r-and-d-opportunities/current-projects/real-time-remote-sensing-based-monitoring-for-the-rice-industry>.
- **S10 — Al-Shammari et al. 2024 (*Remote Sens. Appl. Soc. Environ.* 34:101200).** "Combining Sentinel 1, Sentinel 2 and MODIS data for major winter crop type classification over the Murray Darling Basin in Australia." Labels: **193 cereal + 113 canola samples from harvester yield maps — explicitly confidential**; cereals not split into wheat vs barley. <https://www.sciencedirect.com/science/article/pii/S2352938524000648>.
- **S11 — CSIRO Graincast™ / CropID (wheat, barley, canola) and ePaddocks™ v2 paddock boundaries.** CropID identified crops at field scale across the grainbelt; the technology was exclusively licensed to **Digital Agriculture Services (DAS)** in 2020 (<https://www.csiro.au/en/research/plants/crops/Grains/Graincast>; <https://www.csiro.au/en/news/All/News/2020/March/AI-led-crop-forecasting-global>; review: <https://www.connectsci.au/cp/article/74/6/509/28053>). ePaddocks v2 national paddock boundaries are **commercial** (<https://agdatashop.csiro.au/epaddocks-v2>). Older CSIRO Lockyer Valley crop mapping (Landsat, QLD): <https://data.csiro.au/collection/csiro%3A5990>.
- **GRDC Data Catalogue** items (INVITA satellite/UAV sets, grower profitability, green-on-green imagery) are mediated/restricted-access (<https://data.grdc.com.au>). Usable only via data agreements.
- **Usability verdict:** the single most promising *existing* 2021 label source for the AOI region is S8 (Data Farming polygons + 2018–2021 ground truth). Pursue a data request; budget for refusal.

## 10. S12/S13 — Global benchmark datasets checked for Australian provenance

- **CropHarvest** (<https://github.com/nasaharvest/cropharvest>; Zenodo <https://zenodo.org/records/6855066>) — **[verified by direct download]** 92,786 global features; **868 in Australia, all 2017** (829 `geowiki-landcover-2017`, 39 `croplands`), **no crop-type labels for AU** (crop/non-crop level), ~21 points inside the 2° box containing Wagga at 0.5° grid spacing. Overall license CC BY-SA 4.0 with per-source licenses. Verdict: wrong year, wrong label level — usable only as extra 2017 crop/non-crop positives for a domain-shift experiment.
- **AI4Boundaries** (Waldner & Diakogiannis, ESSD 2023) — Sentinel-2 + aerial ortho photos with parcel vectors; regions are **European countries + New Zealand & US; Australia is not included** (<https://essd.copernicus.org/articles/15/317/2023/>; <https://github.com/waldnerf/ai4boundaries>). (Note: Diakogiannis/Waldner's earlier *Per-field crop classification with ConvNets* work was NSW-based but its labels are not a public download.)
- **Fields of the World (FTW)** — benchmark of 1.6 M parcels across **24 countries, Australia not among them** (<https://source.coop/kerner-lab/fields-of-the-world>; <https://github.com/fieldsoftheworld>). However the **FTW Global product** provides model-inferred field boundaries for **2024 and 2025 covering Australia** as GeoParquet/PMTiles with confidence scores, browsable/downloadable via the FTW Explorer (<https://fieldsofthe.world>; <https://source.coop/ftw/global-data>). Verdict: **no crop type, wrong years — but a strong geometry prior** for the AOI, since paddock boundaries are largely stable between 2021 and 2024/25. Verify the dataset license on the Source Cooperative page before redistribution.
- **EuroCrops** — EU (+ some European) LPIS/GSAA parcels; **no Australia** (<https://github.com/maja601/EuroCrops>). **TimeSen2Crop** — Austria (<https://iris.unitn.it/handle/11572/315283>). **Sen4AgriNet** — France/Spain (<https://github.com/Orion-AI-Lab/S4A>). **TimeSpec4LULC** — global time-series DB for LULC, not AU crop types (<https://essd.copernicus.org/preprints/essd-2021-253/>). None usable.
- **HuggingFace** [verified via API search for "crop australia" / "crop type"] — no Australian crop-type dataset surfaced (closest: `0x365/eo-crop-type-belgium`, `DarthReca/south-africa-crop-type-clouds`). **Zenodo** [verified via API search] — no Australian field-level crop-label dataset surfaced under "australia crop type sentinel".

## 11. S14 — Digital Earth Australia Land Cover (weak mask, open)

- **Product:** DEA Land Cover (Landsat), annual, 30 m, nationally consistent; Level 3 class **111 = Cultivated Terrestrial Vegetation** distinguishes cultivated from natural vegetation. Product page: <https://knowledge.dea.ga.gov.au/data/product/dea-land-cover-landsat/>; GA overview: <https://www.ga.gov.au/scientific-topics/dea/dea-data-and-products/dea-land-cover>. **License: CC BY 4.0** [verified on product page].
- **Access:** public S3 bucket, e.g. continental mosaic
  `https://data.dea.ga.gov.au/derivative/ga_ls_landcover_class_cyear_3/2-0-0/continental_mosaics/2021--P1Y/ga_ls_landcover_class_cyear_3_mosaic_2021--P1Y_level3.tif` (per product page), or `aws s3 --no-sign-request sync s3://dea-public-data/derivative/ga_ls_landcover_class_cyear_3/2-0-0/2021 ...`.
- **Usability verdict:** good open **cropland mask for exactly 2021**, complements CLUM (S3) for sampling design and negative mining. No crop types.

## 12. S15 — Google Satellite Embedding (AlphaEarth) — existence check

Confirmed to exist, with agriculture-relevant official tutorials (Google Earth Engine community tutorial series):

- Dataset page: `GOOGLE/SATELLITE_EMBEDDING/V1/ANNUAL` — <https://developers.google.com/earth-engine/datasets/catalog/GOOGLE_SATELLITE_EMBEDDING_V1_ANNUAL>
- Tutorial 01 (introduction): <https://developers.google.com/earth-engine/tutorials/community/satellite-embedding-01-introduction>
- Tutorial 02 (**unsupervised crop-type mapping**, Cerro Gordo County, Iowa — corn/soy clustering over embeddings + cropland mask): <https://developers.google.com/earth-engine/tutorials/community/satellite-embedding-02-unsupervised-classification> (author: spatialthoughts) [fetched and confirmed]
- Tutorial 03 (**supervised classification**): <https://developers.google.com/earth-engine/tutorials/community/satellite-embedding-03-supervised-classification>
- Third-party notebook touching AlphaEarth + crop-inventory data: <https://github.com/konstantinklemmer/isprs26-embeddings-tutorial>

Relevance: the Iowa tutorial demonstrates exactly the "few/no field labels" pattern (cropland mask → cluster embeddings → assign cluster names with minimal ground truth + area statistics) that fits the Wagga situation — 64-D annual embeddings already encode phenology, and 2021 coverage is available.

---

## 13. Recommendation — what to actually attempt, in priority order

**Tier 1 — download now (all CC BY, zero risk):**
1. **ABARES CLUM-COM Dec 2023 update (2021 nominal), 50 m raster + commodities** — <https://www.agriculture.gov.au/abares/aclump/land-use/data-download>. Weak "cropping vs other" mask + negative mining. Cite DOI 10.25814/2w2p-ph98.
2. **DEA Land Cover 2021 Level 3** (class 111) — <https://knowledge.dea.ga.gov.au/data/product/dea-land-cover-landsat/>. Second opinion on cropland extent in exactly 2021.
3. **WorldCereal RDM Australian collections** (`2021_aus_clumcom_poly_110`, `2021_glo_ewocval_poly_111`; plus 2020/2022 CLUM-COM for temporal context) via the API — distant-domain aux data and the SA canola cluster for sanity-checking classifier transfer. Attribution: CC BY (RDM metadata + Karanam et al. 2024).
4. **FTW Global paddock boundaries for the AOI region (2024/25)** via <https://source.coop/ftw/global-data> or FTW Explorer — geometry prior; verify license on the page before use.

**Tier 2 — weak/context (check terms):**
5. **NSW EO Irrigated Crop Areas (Murrumbidgee)** — CC BY-NC-ND 4.0; use only if non-commercial and no derivative redistribution; confirm AOI overlap.
6. **ABS 2020–21 Agricultural Census SA2 data** — CC BY; area priors for cluster naming / class balance.

**Tier 3 — requests (uncertain, start early):**
7. **GRDC / Data Farming** (Potgieter et al. 2022 route) — 2018–2021 paddock polygons + crop ground truth; the closest thing to a ready-made 2021 Wagga-region label set.
8. **UNE ARSC** (Brinkhoff et al. route; Riverina labels, rice monitoring) and **Charles Sturt University (Wagga campus) / Local Land Services / local agronomists** — 2021 paddock records, harvest records, or co-labelling.
9. **CSIRO AgDataShop / DAS** — only if budget exists (ePaddocks boundaries, CropID-era products).

**Tier 4 — the default plan if all requests fail:**
10. **Expert annotation campaign for 2021** (~3–5 expert-days): tile the AOI into paddocks (FTW/global boundaries or WSII-style oversegmentation of 2021 Sentinel-2), then photo-interpret each paddock against the 2021 Sentinel-2 time series + latest available VHR basemap, targeting **300–600 paddocks** across wheat, barley, canola, pulses, summer crops, pasture/fallow. Cross-check class areas against ABS SA2 2020–21 statistics. This is the only verified route to a credible supervised Wagga 2021 field classifier, and it composes naturally with the AlphaEarth workflow of §12.

---

## 14. Reproduction appendix (commands used 2026-08-28)

```bash
# WorldCereal RDM: list public collections (266)
curl -s "https://ewoc-rdm-api.iiasa.ac.at/collections" | jq .totalCount

# Search Australia / Wagga / 2021
curl -s "https://ewoc-rdm-api.iiasa.ac.at/collections/search?Bbox=112&Bbox=-44&Bbox=154&Bbox=-10"
curl -s "https://ewoc-rdm-api.iiasa.ac.at/collections/search?Bbox=147.0&Bbox=-35.9&Bbox=148.2&Bbox=-34.6"
curl -s "https://ewoc-rdm-api.iiasa.ac.at/collections/search?Bbox=112&Bbox=-44&Bbox=154&Bbox=-10&ValidityTime.Start=2021-01-01T00%3A00%3A00Z&ValidityTime.End=2021-12-31T00%3A00%3A00Z"

# Crop stats + sample download for the two 2021 collections
curl -s "https://ewoc-rdm-api.iiasa.ac.at/collections/2021_aus_clumcom_poly_110/items/codestats"
curl -s "https://ewoc-rdm-api.iiasa.ac.at/collections/2021_aus_clumcom_poly_110/download"
#   -> https://ewocstorage.blob.core.windows.net/public/2021_aus_clumcom_poly_110/2021_AUS_CLUM-COM_POLY_110.geoparquet
curl -s "https://ewoc-rdm-api.iiasa.ac.at/collections/2021_glo_ewocval_poly_111/download"
#   -> https://ewocstorage.blob.core.windows.net/public/2021_glo_ewocval_poly_111/2021_GLO_EWOC-VAL_POLY_111.geoparquet

# Intersect with AOI (python + shapely): box(147.3184288,-35.1615050,147.5912996,-34.9350503)
#   clumcom 2021: 0 feats in AOI; 1 feat within +/-30 km box
#   ewocval 2021: 0 feats in AOI and within +/-30 km box

# CropHarvest AU count
curl -sL "https://zenodo.org/records/6855066/files/labels.geojson?download=1" -o labels.geojson
#   -> 92,786 global feats; 868 in AU (2017; geowiki-landcover-2017 + croplands); ~21 in 2-deg Wagga box

# EWOC legend used for decoding
curl -s "https://artifactory.vgt.vito.be/artifactory/auxdata-public/worldcereal/legend/WorldCereal_LC_CT_legend_latest.csv"
```

## 15. Explicitly not found / not verified (honesty ledger)

- **No open field-level crop-type (species) polygons for NSW 2021 were found anywhere** — government, academic, or ML-benchmark. All apparent candidates turned out horticulture-only, non-2021, non-field, or non-public.
- No dataset named exactly "TimeSpec" for crop type was found (nearest: TimeSen2Crop — Austria; TimeSpec4LULC — LULC); treat "TimeSpec" references accordingly.
- SPIDER was not confirmed as a distribution channel for any Australian reference collection; only the RDM/Zenodo channels above were verified.
- FTW Global license, the exact AOI overlap of the NSW irrigated-crop mapping, and per-layer terms of the NWGA layer were **not** verified in this pass.
- Pixel-level verification of CLUM "Cropping" over the AOI was not performed (raster not downloaded here); it is an expectation, not a measurement.
- The claim that WorldCereal's 2021 wheat/maize products have poor local accuracy in Australia is an **inference** from the verified absence of Australian crop-type training data in the RDM, not a measured result.

## 16. Key references

1. WorldCereal RDM — <https://rdm.esa-worldcereal.org/map> · <https://worldcereal.github.io/worldcereal-documentation/rdm/explore.html> · API <https://ewoc-rdm-api.iiasa.ac.at> · demo notebook <https://github.com/WorldCereal/worldcereal-classification/blob/main/notebooks/worldcereal_RDM_demo.ipynb>
2. WorldCereal Zenodo snapshots — <https://zenodo.org/records/7593734> · <https://zenodo.org/records/17288873>
3. WorldCereal ESSD paper — <https://essd.copernicus.org/articles/15/5491/2023/>
4. ABARES CLUM/CLUM-COM — <https://www.agriculture.gov.au/abares/aclump/land-use/catchment-scale-land-use-and-commodities-update-2023> · <https://www.agriculture.gov.au/abares/aclump/land-use/data-download> · <https://www.data.gov.au/data/dataset/clum-dec2020>
5. NSW EO Irrigated Crop Areas — <https://www.data.nsw.gov.au/data/en/dataset/earth-observation-irrigated-crop-areas> · NSW Land Use — <https://data.nsw.gov.au/data/dataset/nsw-land-use>
6. ABS Agricultural Commodities 2020–21 — <https://www.abs.gov.au/methodologies/agricultural-commodities-australia-methodology/2020-21> · Broadacre Crops — <https://www.abs.gov.au/statistics/industry/agriculture/australian-agriculture-broadacre-crops/2022-23>
7. NWGA Irrigation Data — <https://gis.environment.gov.au/gispub/rest/services/water/NWGA_Irrigation_Data/MapServer>
8. Potgieter, GRDC 2022 — <https://grdc.com.au/__data/assets/pdf_file/0018/572310/Paper-Potgieter-Andries-February-2022.pdf> · GRDC Data Catalogue — <https://data.grdc.com.au>
9. Brinkhoff et al. 2020 — <https://www.mdpi.com/2072-4292/12/1/96> · UNE ARSC rice project — <https://www.une.edu.au/about-une/faculty-of-science-agriculture-business-and-law/school-of-science-and-technology/research/applied-agricultural-remote-sensing-centre/collaborative-r-and-d-opportunities/current-projects/real-time-remote-sensing-based-monitoring-for-the-rice-industry>
10. Al-Shammari et al. 2024 — <https://www.sciencedirect.com/science/article/pii/S2352938524000648>
11. CSIRO Graincast / ePaddocks — <https://www.csiro.au/en/research/plants/crops/Grains/Graincast> · <https://agdatashop.csiro.au/epaddocks-v2> · <https://data.csiro.au/collection/csiro%3A5990>
12. CropHarvest — <https://github.com/nasaharvest/cropharvest> · <https://zenodo.org/records/6855066>
13. AI4Boundaries — <https://essd.copernicus.org/articles/15/317/2023/> · <https://github.com/waldnerf/ai4boundaries> · EuroCrops — <https://github.com/maja601/EuroCrops> · TimeSen2Crop — <https://iris.unitn.it/handle/11572/315283>
14. Fields of the World — <https://source.coop/kerner-lab/fields-of-the-world> · <https://source.coop/ftw/global-data> · <https://fieldsofthe.world>
15. DEA Land Cover — <https://knowledge.dea.ga.gov.au/data/product/dea-land-cover-landsat/> · <https://www.ga.gov.au/scientific-topics/dea/dea-data-and-products/dea-land-cover>
16. Google Satellite Embedding — <https://developers.google.com/earth-engine/datasets/catalog/GOOGLE_SATELLITE_EMBEDDING_V1_ANNUAL> · tutorials 01–05 (see §12)
