/**
 * Zod-validated schema for `terrain/terrain_manifest.json`
 * (docs/data-formats.md is the binding contract; data-prep/build_terrain_pyramid.py
 * is the producer).
 *
 * Unknown manifest fields (e.g. `source`) are stripped silently — the schema
 * only describes what the terrain subsystem consumes.
 */
import { z } from 'zod';

export const TerrainAoiSchema = z.object({
  west: z.number(),
  south: z.number(),
  east: z.number(),
  north: z.number(),
  crs: z.string().optional(),
});

export const TileQuantisationSchema = z.object({
  elevationOffset: z.number(),
  elevationScale: z.number(),
  nodata: z.number().optional(),
  /** Payload encoding; absent means legacy raw little-endian uint16. */
  encoding: z.enum(['raw', 'delta-shuffle']).optional(),
});

export const TerrainLevelSchema = z.object({
  /** Nominal grid resolution in metres per vertex. */
  res: z.number(),
  /** Vertices per tile axis (126 / 51 / 101 / 201). */
  vertices: z.number().int().positive(),
  /** Tile grid shape as "rows x cols" (e.g. "5x5", "25x25"). */
  tiles: z.string().regex(/^\d+x\d+$/),
  /** Tile extent in metres (5000 overview / 1000 lod). */
  tileSizeM: z.number().positive(),
});

export const TerrainManifestSchema = z.object({
  aoi: TerrainAoiSchema,
  origin: z.object({ easting: z.number(), northing: z.number() }),
  /** First DTM percentile rounded DOWN to 5 m; scene localY origin. */
  baseElevation: z.number(),
  firstPercentileElevation: z.number().optional(),
  levels: z.object({
    overview40: TerrainLevelSchema,
    lod20: TerrainLevelSchema,
    lod10: TerrainLevelSchema,
    lod05: TerrainLevelSchema,
  }),
  /** Per-overview-block quantisation metadata keyed by file name. */
  overview: z.record(z.string(), TileQuantisationSchema),
  /** Per-level, per-tile quantisation metadata keyed by file name. */
  lodTiles: z.record(
    z.string(),
    z.record(z.string(), TileQuantisationSchema),
  ),
});

export type TerrainAoi = z.infer<typeof TerrainAoiSchema>;
export type TileQuantisation = z.infer<typeof TileQuantisationSchema>;
export type TerrainLevel = z.infer<typeof TerrainLevelSchema>;
export type TerrainManifest = z.infer<typeof TerrainManifestSchema>;

/** Throws a descriptive Error when the manifest does not match the schema. */
export function parseTerrainManifest(data: unknown): TerrainManifest {
  const result = TerrainManifestSchema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues
      .slice(0, 10)
      .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
      .join('; ');
    throw new Error(`terrain_manifest.json failed schema validation: ${issues}`);
  }
  return result.data;
}

/** "5x5" -> { rows: 5, cols: 5 } (falls back to 1x1 on malformed input). */
export function parseTileGrid(tiles: string): { rows: number; cols: number } {
  const match = /^(\d+)x(\d+)$/.exec(tiles);
  if (!match) {
    return { rows: 1, cols: 1 };
  }
  return { rows: Number(match[1]), cols: Number(match[2]) };
}

/**
 * Looks up the quantisation metadata for one tile.
 * `level` is either 'overview40' (block_<r>_<c>.bin.zlib) or a lod level
 * (tile_<r>_<c>.bin.zlib).
 */
export function tileMetadata(
  manifest: TerrainManifest,
  level: string,
  row: number,
  col: number,
): TileQuantisation | undefined {
  const file =
    level === 'overview40'
      ? `block_${row}_${col}.bin.zlib`
      : `tile_${row}_${col}.bin.zlib`;
  if (level === 'overview40') {
    return manifest.overview[file];
  }
  return manifest.lodTiles[level]?.[file];
}
