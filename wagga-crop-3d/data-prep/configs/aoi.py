"""Fixed AOI constants for the wagga-crop-3d project. Single source of truth."""

# CRS: GDA2020 / MGA Zone 55
CRS = "EPSG:7855"

AOI_BBOX_EEPSG = {
    "west": 529000.0,
    "south": 6109000.0,
    "east": 554000.0,
    "north": 6134000.0,
}

AOI_WGS84 = (147.3184288, -35.1615050, 147.5912996, -34.9350503)

ORIGIN_E = 541500.0
ORIGIN_N = 6121500.0

# Grid definitions
TERRAIN_GRID = {
    "width": 5000, "height": 5000, "res": 5.0,
    "transform": [5, 0, 529000, 0, -5, 6134000],
}
THEMATIC_GRID = {
    "width": 2500, "height": 2500, "res": 10.0,
    "transform": [10, 0, 529000, 0, -10, 6134000],
}

DATA_YEAR = 2021
CONFIDENCE_THRESHOLD = 60  # /100

# Base class IDs (see goal doc section 8)
CLASS_IDS = {
    0: "NoData", 1: "Water", 2: "Built-up", 3: "Tree cover", 4: "Shrubland",
    5: "Grassland / pasture proxy", 6: "Bare or sparse", 7: "Wetland / other natural cover",
    10: "Cropland unresolved", 20: "Winter cereals", 21: "Maize",
    22: "Other temporary crops", 23: "Low-confidence crop", 24: "Spring cereals",
}
