/**
 * Hover-gate + area-row contract (UI fixes):
 *   - exactly the 11 stats-backed display classes are hoverable,
 *   - every hoverable class resolves label → class_area.json area row,
 *   - the recoloured Built-up swatch stays clearly distinct from the rest.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLASS_TABLE,
  HOVERABLE_DISPLAY_CLASS_IDS,
  getClassColor,
  isHoverableDisplayClass,
} from '../../src/layers/aoi';
import { classIdToCssColor } from '../../src/layers/thematicDecode';
import { buildClassAreaById, buildFieldAreaById } from '../../src/layers/stats';

const CLASS_AREA = JSON.parse(
  readFileSync(
    new URL('../../public/data/wagga-2021/stats/class_area.json', import.meta.url),
    'utf-8',
  ),
) as { display_class_area_km2: Record<string, number> };

describe('hoverable display classes', () => {
  it('is exactly ids 1-6, 10 and 20-23 (NoData 0 / spring 24 / fine 30+ excluded)', () => {
    expect([...HOVERABLE_DISPLAY_CLASS_IDS].sort((a, b) => a - b)).toEqual([
      1, 2, 3, 4, 5, 6, 10, 20, 21, 22, 23,
    ]);
    expect(isHoverableDisplayClass(0)).toBe(false);
    expect(isHoverableDisplayClass(7)).toBe(false);
    expect(isHoverableDisplayClass(24)).toBe(false);
    expect(isHoverableDisplayClass(30)).toBe(false);
  });

  it('every hoverable class has a table label, a CSS colour and a stats area row', () => {
    for (const id of HOVERABLE_DISPLAY_CLASS_IDS) {
      const info = CLASS_TABLE.find((c) => c.id === id);
      expect(info, `class table row for id ${id}`).toBeDefined();
      expect(
        CLASS_AREA.display_class_area_km2[info.label],
        `class_area.json row for "${info.label}"`,
      ).toBeTypeOf('number');
      expect(classIdToCssColor(id)).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it('every stats area label maps back to a hoverable class (label join is lossless)', () => {
    const hoverLabels = new Set(
      CLASS_TABLE
        .filter((c) => HOVERABLE_DISPLAY_CLASS_IDS.includes(c.id))
        .map((c) => c.label),
    );
    for (const label of Object.keys(CLASS_AREA.display_class_area_km2)) {
      expect(hoverLabels.has(label), label).toBe(true);
    }
  });
});

describe('buildClassAreaById (Area: — fix — id-keyed area join)', () => {
  const stats = { display_class_area_km2: CLASS_AREA.display_class_area_km2 };

  it('resolves an area for ALL 11 hoverable ids from the shipped stats JSON', () => {
    const areas = buildClassAreaById(stats);
    expect(areas.size).toBe(11);
    for (const id of HOVERABLE_DISPLAY_CLASS_IDS) {
      const area = areas.get(id);
      expect(area, `area for class id ${id}`).toBeTypeOf('number');
      expect(area as number, `positive area for id ${id}`).toBeGreaterThan(0);
    }
  });

  it('joins the documented values (Winter cereals ≈91.5, Built-up ≈29.2, Maize ≈0.28)', () => {
    const areas = buildClassAreaById(stats);
    expect(areas.get(20)).toBeCloseTo(91.453, 3);
    expect(areas.get(2)).toBeCloseTo(29.202, 3);
    expect(areas.get(21)).toBeCloseTo(0.282, 3);
  });

  it('survives label drift via normalized join (case / spacing / punctuation)', () => {
    const drifted = {
      display_class_area_km2: {
        'winter  CEREALS': 91.453,
        'built-up.': 29.202,
        'Tree  cover': 49.957,
        shrubland: 0.008,
        'GRASSLAND / pasture proxy': 298.87,
        'bare or sparse': 1.25,
        'cropland unresolved': 50.535,
        'maize ': 0.282,
        'other temporary crops': 85.148,
        'low-confidence crop': 14.697,
        water: 3.598,
      },
    };
    const areas = buildClassAreaById(drifted);
    expect(areas.size).toBe(11);
    expect(areas.get(20)).toBeCloseTo(91.453, 3);
    expect(areas.get(2)).toBeCloseTo(29.202, 3);
  });

  it('falls back to positional mapping (JSON key order == ascending class id)', () => {
    // Keys are unmatchable placeholders but sit in the generator's id order
    // (1..6, 10, 20..23) — the positional fallback must still resolve them.
    const positional = {
      display_class_area_km2: {
        a: 3.598, // 1
        b: 29.202, // 2
        c: 49.957, // 3
        d: 0.008, // 4
        e: 298.87, // 5
        f: 1.25, // 6
        g: 50.535, // 10
        h: 91.453, // 20
        i: 0.282, // 21
        j: 85.148, // 22
        k: 14.697, // 23
      },
    };
    const areas = buildClassAreaById(positional);
    expect(areas.size).toBe(11);
    expect(areas.get(1)).toBeCloseTo(3.598, 3);
    expect(areas.get(20)).toBeCloseTo(91.453, 3);
    expect(areas.get(23)).toBeCloseTo(14.697, 3);
  });

  it('degrades to an empty map when stats are missing or counts misalign', () => {
    expect(buildClassAreaById(null).size).toBe(0);
    expect(buildClassAreaById(undefined).size).toBe(0);
    // 10 rows for 11 ids: positional fallback is unsafe → only label joins win.
    const short = { display_class_area_km2: { 'Winter cereals': 91.453 } };
    const areas = buildClassAreaById(short);
    expect(areas.size).toBe(1);
    expect(areas.get(20)).toBeCloseTo(91.453, 3);
  });
});

describe('buildFieldAreaById (hover area semantics: Field vs Class total)', () => {
  it('parses fields/field_attributes.json fields[] into field_id → km²', () => {
    const areas = buildFieldAreaById({
      boundary_source: 'FTW AI-derived field segmentation',
      count: 2,
      total_ha: 113.48,
      fields: [
        { field_id: 1378, area_ha: 113.24, majority_display_class: 20 },
        { field_id: 2, area_ha: 0.24, majority_display_class: 0 },
        { field_id: '44', area_ha: '12.5' }, // string ids/values still join
      ],
    });
    expect(areas.get(1378)).toBeCloseTo(1.1324, 6);
    expect(areas.get(2)).toBeCloseTo(0.0024, 6);
    expect(areas.get(44)).toBeCloseTo(0.125, 6);
  });

  it('degrades to an empty map on malformed/missing payloads', () => {
    expect(buildFieldAreaById(null).size).toBe(0);
    expect(buildFieldAreaById({}).size).toBe(0);
    expect(buildFieldAreaById({ fields: 'nope' }).size).toBe(0);
    expect(buildFieldAreaById({ fields: [null, { field_id: 'x', area_ha: 1 }, {}] }).size).toBe(0);
  });
});

describe('Built-up colour', () => {
  const rgb = (c: number): [number, number, number] => [
    (c >> 16) & 0xff,
    (c >> 8) & 0xff,
    c & 0xff,
  ];
  const dist = (a: number, b: number): number => {
    const [r1, g1, b1] = rgb(a);
    const [r2, g2, b2] = rgb(b);
    return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
  };

  it('is the plum-magenta 0xa85587 (replacing 0xd8484f)', () => {
    expect(getClassColor(2)).toBe(0xa85587);
  });

  it('keeps >= 60 RGB distance to every other class colour', () => {
    const builtUp = getClassColor(2);
    for (const c of CLASS_TABLE) {
      if (c.id === 2) continue;
      expect(dist(builtUp, c.color), `vs ${c.label}`).toBeGreaterThanOrEqual(60);
    }
  });
});

describe('neon display curve (task 7 — JS mirror of the shader constants)', () => {
  // Mirrors neonColor() in GlobalTextureManager's FRAGMENT_SHADER: gamma 0.85
  // lift + 1.3x chroma stretch around the Rec.709 luma. Keep in sync when
  // tuning the GLSL constants.
  const GAMMA = 0.85;
  const SATURATION = 1.3;

  function rgb(c: number): [number, number, number] {
    return [(c >> 16) & 0xff, (c >> 8) & 0xff, c & 0xff];
  }

  function neonColor(c: number): [number, number, number] {
    const [r, g, b] = rgb(c).map((v) => Math.pow(v / 255, GAMMA));
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const stretch = (v: number): number =>
      Math.min(1, Math.max(0, luma + (v - luma) * SATURATION)) * 255;
    return [stretch(r), stretch(g), stretch(b)];
  }

  function dist(
    a: [number, number, number],
    b: [number, number, number],
  ): number {
    return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  }

  it('does not shrink the visible-palette separation below the raw baseline', () => {
    // The hover/legend palette excludes Spring cereals (id 24, in_legend
    // false). The raw minimum pair is Grassland–Bare at 42.5; the neon curve
    // must stay comfortably above that.
    const visible = CLASS_TABLE.filter((c) => c.id !== 0 && c.id !== 24 && c.id < 30);
    const neonMin = Math.min(
      ...visible.flatMap((a, i) =>
        visible.slice(i + 1).map((b) => dist(neonColor(a.color), neonColor(b.color))),
      ),
    );
    expect(neonMin).toBeGreaterThanOrEqual(45);
  });

  it('keeps Built-up clearly apart from Other temporary crops', () => {
    const d = dist(neonColor(getClassColor(2)), neonColor(getClassColor(22)));
    expect(d).toBeGreaterThanOrEqual(65);
  });

  it('lifts brightness without clipping the palette into a white blob', () => {
    const maskClasses = CLASS_TABLE.filter((c) => c.id !== 0 && c.id < 30);
    const rawMean =
      maskClasses.reduce((sum, c) => {
        const [r, g, b] = neonColor(c.color);
        return sum + (r + g + b) / 3;
      }, 0) / maskClasses.length;
    // Gamma lift + chroma stretch brighten the palette on average...
    expect(rawMean).toBeGreaterThan(140);
    // ...but every colour keeps chroma structure (no white-out).
    for (const c of maskClasses) {
      const [r, g, b] = neonColor(c.color);
      expect(Math.max(r, g, b)).toBeLessThanOrEqual(255);
      expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeGreaterThan(10);
    }
  });
});
