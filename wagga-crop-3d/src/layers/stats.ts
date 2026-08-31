/**
 * Zod schemas + readable parse errors for the JSON stats assets under
 * public/data/wagga-2021, and the legend builder that joins them with the
 * class table.
 *
 * Shapes mirror data-prep/generate_reports.py exactly:
 *   stats/class_area.json       { unit, pixel_area_m2, grid, raw_class_counts_px,
 *                                 display_class_counts_px, display_class_area_km2,
 *                                 display_cleaning }
 *   stats/crop_model_enable.json { "<Class label>": { available_over_aoi,
 *                                 confident_area_km2, median_confidence,
 *                                 dedicated_3d_model, in_legend } }
 *   attribution.json            { terrain[], sentinel2[], landcover[],
 *                                 cropland[], embedding[], note }
 */

import { z } from 'zod';
import type { LegendData, LegendEntry, ThematicViewMode } from '../types';
import { CLASS_TABLE, HOVERABLE_DISPLAY_CLASS_IDS } from './aoi';
import { classIdToCssColor, isCropClass } from './thematicDecode';

/* ------------------------------------------------------------------------ */
/* Class-id → area join (hover tooltip / readout, task "Area: —" fix)         */
/* ------------------------------------------------------------------------ */

/**
 * Builds the field-id → area (km²) map from fields/field_attributes.json:
 * `{ fields: [{ field_id, area_ha, … }] }` (data-prep/generate_reports.py).
 * area_ha is converted to km² (1 km² = 100 ha). The payload is optional
 * infrastructure — anything unexpected degrades to an empty map and the hover
 * tooltip falls back to the class-total area.
 */
export function buildFieldAreaById(payload: unknown): Map<number, number> {
  const result = new Map<number, number>();
  if (typeof payload !== 'object' || payload === null) {
    return result;
  }
  const fields = (payload as { fields?: unknown }).fields;
  if (!Array.isArray(fields)) {
    return result;
  }
  for (const entry of fields) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as { field_id?: unknown; area_ha?: unknown };
    const fieldId = Number(record.field_id);
    const areaHa = Number(record.area_ha);
    if (Number.isFinite(fieldId) && Number.isFinite(areaHa) && areaHa >= 0) {
      result.set(fieldId, areaHa / 100);
    }
  }
  return result;
}

/**
 * Normalises a class label for the area join: case-, whitespace- and
 * separator-insensitive ("Winter cereals" ≡ "winter  cereals.").
 */
function normalizeLabel(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, '');
}

/**
 * Builds the hover-time class-id → area (km²) map straight from the parsed
 * stats/class_area.json (display_class_area_km2). Two-stage join so every
 * hoverable class resolves:
 *
 *  1. LABEL JOIN — CLASS_TABLE label ↔ JSON key, both normalised (case,
 *     whitespace and punctuation differences cannot break it).
 *  2. POSITIONAL FALLBACK — display_class_area_km2 keys are emitted by
 *     data-prep/generate_reports.py in ascending display-class-id order
 *     (1..6, 10, 20..23), so when the counts line up each remaining id takes
 *     the entry at its sorted position.
 *
 * Missing stats degrade to an empty map (tooltip shows "Area: —").
 */
export function buildClassAreaById(stats: { display_class_area_km2: Record<string, number> } | null | undefined): Map<number, number> {
  const ids = [...HOVERABLE_DISPLAY_CLASS_IDS].sort((a, b) => a - b);
  const result = new Map<number, number>();
  const entries = Object.entries(stats?.display_class_area_km2 ?? {});

  const byNormalizedKey = new Map<string, number>();
  for (const [key, value] of entries) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      byNormalizedKey.set(normalizeLabel(key), value);
    }
  }
  for (const id of ids) {
    const info = CLASS_TABLE.find((c) => c.id === id);
    if (!info) continue;
    const area = byNormalizedKey.get(normalizeLabel(info.label));
    if (area !== undefined) {
      result.set(id, area);
    }
  }

  // Positional fallback — only trustworthy when the row counts align exactly.
  if (result.size < ids.length && entries.length === ids.length) {
    ids.forEach((id, index) => {
      if (result.has(id)) return;
      const value = entries[index]?.[1];
      if (typeof value === 'number' && Number.isFinite(value)) {
        result.set(id, value);
      }
    });
  }
  return result;
}

/* ------------------------------------------------------------------------ */
/* Schemas                                                                   */
/* ------------------------------------------------------------------------ */

const countMapSchema = z.record(z.string(), z.number());

export const ClassAreaStatsSchema = z.object({
  unit: z.string(),
  pixel_area_m2: z.number(),
  grid: z.string().optional(),
  raw_class_counts_px: countMapSchema.optional(),
  display_class_counts_px: countMapSchema.optional(),
  display_class_area_km2: countMapSchema,
  display_cleaning: z.unknown().optional(),
});

export type ClassAreaStats = z.infer<typeof ClassAreaStatsSchema>;

export const CropModelEnableEntrySchema = z.object({
  available_over_aoi: z.boolean(),
  confident_area_km2: z.number(),
  median_confidence: z.number(),
  dedicated_3d_model: z.boolean(),
  in_legend: z.boolean(),
});

export const CropModelEnableSchema = z.record(z.string(), CropModelEnableEntrySchema);

export type CropModelEnable = z.infer<typeof CropModelEnableSchema>;

export const AttributionSchema = z.object({
  terrain: z.array(z.string()).optional(),
  sentinel2: z.array(z.string()).optional(),
  landcover: z.array(z.string()).optional(),
  cropland: z.array(z.string()).optional(),
  embedding: z.array(z.string()).optional(),
  note: z.string().optional(),
});

export type Attribution = z.infer<typeof AttributionSchema>;

/* ------------------------------------------------------------------------ */
/* Parsing with readable errors                                              */
/* ------------------------------------------------------------------------ */

/**
 * JSON.parse + zod parse with a single readable error message that names the
 * source asset. Throws `Error` (never a zod-only type) so callers can surface
 * `stats/class_area.json: invalid JSON — Unexpected token ...` style messages.
 */
export function parseJsonWithSchema<T>(raw: string, schema: z.ZodType<T>, source: string): T {
  let data: unknown;
  try {
    data = JSON.parse(raw) as unknown;
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`${source}: invalid JSON — ${reason}`);
  }
  const result = schema.safeParse(data);
  if (!result.success) {
    const issues = result.error.issues
      .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`)
      .join('; ');
    throw new Error(`${source}: schema validation failed — ${issues}`);
  }
  return result.data;
}

/** Fetch + parse a JSON asset; throws a readable Error on HTTP/parse issues. */
export async function fetchJsonWithSchema<T>(
  url: string,
  schema: z.ZodType<T>,
  source = url,
): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${source}: HTTP ${response.status} ${response.statusText || ''}`.trim());
  }
  return parseJsonWithSchema(await response.text(), schema, source);
}

/* ------------------------------------------------------------------------ */
/* Legend builder                                                            */
/* ------------------------------------------------------------------------ */

/** Synthetic legend ids for non-class entries (never collide with class ids). */
export const LEGEND_SYNTHETIC_ID = {
  crop: -1,
  nonCrop: -2,
  confidenceRamp: -3,
  noData: -4,
} as const;

/** Legend payload for one view mode, joined against stats (may be null). */
export function buildLegend(
  mode: ThematicViewMode,
  stats: ClassAreaStats | null,
  modelEnable: CropModelEnable | null,
): LegendData {
  const areas = stats?.display_class_area_km2 ?? null;
  const counts = stats?.display_class_counts_px ?? null;

  const entryFor = (id: number): LegendEntry => {
    const info = CLASS_TABLE.find((c) => c.id === id);
    const label = info?.label ?? `Class ${id}`;
    return {
      id,
      label,
      color: classIdToCssColor(id),
      areaKm2: areas ? (areas[label] ?? null) : null,
      countPx: counts ? (counts[String(id)] ?? null) : null,
    };
  };

  switch (mode) {
    case 'cropland': {
      const cropArea = areas
        ? Object.entries(areas)
            .filter(([label]) => CLASS_TABLE.some((c) => c.isCrop && c.label === label))
            .reduce((sum, [, v]) => sum + v, 0)
        : null;
      return {
        mode,
        entries: [
          { id: LEGEND_SYNTHETIC_ID.crop, label: 'Cropland', color: '#59c26b', areaKm2: cropArea, countPx: null },
          { id: LEGEND_SYNTHETIC_ID.nonCrop, label: 'Non-cropland', color: '#9aa4ad', areaKm2: null, countPx: null },
          { id: LEGEND_SYNTHETIC_ID.noData, label: 'NoData', color: 'transparent', areaKm2: null, countPx: null },
        ],
        note: 'Binary crop vs non-crop mask (display classes 10–23).',
      };
    }
    case 'confidence':
      return {
        mode,
        entries: [
          {
            id: LEGEND_SYNTHETIC_ID.confidenceRamp,
            label: 'WorldCereal confidence',
            color: 'linear-gradient(90deg, #4b4f55, #ffffff)',
            areaKm2: null,
            countPx: null,
          },
        ],
        note: 'Grey ramp 0–100 (G byte); only pixels with crop information are shaded.',
      };
    case 'raw': {
      const entries = CLASS_TABLE.filter((c) => c.id !== 0).map((c) => entryFor(c.id));
      return {
        mode,
        entries,
        note: 'Raw crop-model classes before display cleaning (crop_class_raw_2021).',
      };
    }
    case 'display':
    case 'coarse':
    default: {
      const entries = CLASS_TABLE.filter((c) => c.id !== 0).map((c) => entryFor(c.id));
      const spring = modelEnable?.['Spring cereals'];
      const note =
        mode === 'display'
          ? 'Harmonised display classes; A-flag bit0 = raw temporary-crop detection ' +
            '(unflagged unresolved cropland is dimmed).'
          : 'All harmonised display classes.';
      return {
        mode,
        entries: spring && !spring.in_legend ? entries.filter((e) => e.id !== 24) : entries,
        note,
      };
    }
  }
}

/** True when crop_model_enable.json grants a dedicated 3D model to a label. */
export function hasDedicated3dModel(enable: CropModelEnable | null, label: string): boolean {
  return enable?.[label]?.dedicated_3d_model ?? false;
}

/** Convenience re-export: whether a display id is cropland in the binary view. */
export { isCropClass };
