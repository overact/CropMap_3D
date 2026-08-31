import { describe, expect, it } from 'vitest';
import { CROP_SHOWCASE_ENTRIES, CropShowcase } from '../../src/crops/CropShowcase';

describe('CropShowcase', () => {
  it('contains seven explicit, non-geospatial crop examples (4 map classes + 3 catalogue-only styles)', () => {
    const showcase = new CropShowcase();
    expect(showcase.root.children).toHaveLength(7);
    expect(showcase.root.visible).toBe(false);
    showcase.dispose();
  });

  it('keeps generic crop labels and the catalogue-only scientific gates explicit', () => {
    const notes = CROP_SHOWCASE_ENTRIES.map((entry) => entry.note).join(' ');
    expect(notes).toContain('not wheat/barley identification');
    expect(notes).toContain('not canola/pulses identification');
    expect(notes).toContain('0.28 km² fails the §6 dedicated-model gate');
    expect(notes).toContain('awaits validated fine classification');
    expect(notes).toContain('layer default off');
  });

  it('rebuilds standard and low-power models without changing catalogue slots', () => {
    const showcase = new CropShowcase();
    const standardVertices = showcase.root.children.reduce((sum, slot) => {
      const crop = slot.children[1];
      return sum + ((crop as { geometry?: { getAttribute(name: string): { count: number } } }).geometry?.getAttribute('position').count ?? 0);
    }, 0);
    showcase.setLowPower(true);
    const lowVertices = showcase.root.children.reduce((sum, slot) => {
      const crop = slot.children[1];
      return sum + ((crop as { geometry?: { getAttribute(name: string): { count: number } } }).geometry?.getAttribute('position').count ?? 0);
    }, 0);
    expect(showcase.root.children).toHaveLength(7);
    expect(lowVertices).toBeLessThan(standardVertices);
    showcase.dispose();
  });
});
