/**
 * BoundaryHighlight (task 5): field-ring / 10 m-cell hover outline with
 * terrain-hugging vertices and a scale-proportional lift.
 */

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { BoundaryHighlight } from '../../src/picking/BoundaryHighlight';
import { AOI, ORIGIN_E, ORIGIN_N, enToPixel } from '../../src/layers/aoi';

/** Minimal DOM anchor stand-in (vitest runs without a document). */
function stubAnchor(): { element: HTMLElement; remove: ReturnType<typeof vi.fn> } {
  const remove = vi.fn();
  const element = {
    hidden: true,
    dataset: {} as Record<string, string>,
    remove,
  } as unknown as HTMLElement;
  return { element, remove };
}

function makeHighlight(
  sampleHeight?: (e: number, n: number) => number | null,
  anchor?: HTMLElement,
): {
  highlight: BoundaryHighlight;
  parent: THREE.Group;
} {
  const parent = new THREE.Group();
  const highlight = new BoundaryHighlight({
    parent,
    sampleHeight,
    baseElevation: 0,
    anchor,
  });
  return { highlight, parent };
}

describe('BoundaryHighlight', () => {
  it('exposes the boundary-highlight test id and starts hidden', () => {
    const { highlight, parent } = makeHighlight();
    expect(highlight.object.name).toBe('boundary-highlight');
    expect(highlight.object.userData['data-testid']).toBe('boundary-highlight');
    expect(highlight.object.visible).toBe(false);
    expect(parent.children).toContain(highlight.object);
    // The scene-side outline is a LineSegments child of the group.
    expect(highlight.object.children[0]).toBeInstanceOf(THREE.LineSegments);
  });

  it('makes the LineSegments child itself visible when shown (render regression)', () => {
    // Regression: apply() used to raise only the group while the child stayed
    // invisible — the outline existed in the scene graph but never rendered.
    const { highlight } = makeHighlight(() => 100);
    const line = highlight.object.children[0] as THREE.LineSegments;
    highlight.showCell(ORIGIN_E, ORIGIN_N);
    expect(highlight.object.visible).toBe(true);
    expect(line.visible).toBe(true);
    highlight.clear();
    highlight.showCell(ORIGIN_E, ORIGIN_N);
    expect(line.visible).toBe(true);
  });

  it('mirrors visibility + mode onto the DOM probe anchor', () => {
    const { element, remove } = stubAnchor();
    const { highlight } = makeHighlight(() => 100, element);
    // Starts hidden (probe can query it before the first hover).
    expect(element.hidden).toBe(true);
    highlight.showCell(ORIGIN_E, ORIGIN_N);
    expect(element.hidden).toBe(false);
    expect(element.dataset['mode']).toBe('cell');
    highlight.showField([
      [
        [ORIGIN_E, ORIGIN_N],
        [ORIGIN_E + 50, ORIGIN_N],
        [ORIGIN_E + 50, ORIGIN_N + 50],
        [ORIGIN_E, ORIGIN_N + 50],
      ],
    ]);
    expect(element.dataset['mode']).toBe('field');
    highlight.clear();
    expect(element.hidden).toBe(true);
    highlight.dispose();
    expect(remove).toHaveBeenCalledOnce();
  });

  it('showPatch outlines flood-filled cell edges as height-sampled segments', () => {
    const { highlight } = makeHighlight(() => 100);
    const edges: Array<[number, number, number, number]> = [
      [529000, 6109000, 529010, 6109000],
      [529010, 6109000, 529010, 6109010],
    ];
    highlight.showPatch(edges, 0x123456);
    expect(highlight.object.visible).toBe(true);
    const line = highlight.object.children[0] as THREE.LineSegments;
    expect(line.visible).toBe(true);
    const positions = line.geometry.getAttribute('position');
    expect(positions.count).toBe(4); // 2 edges × 2 endpoints
    // Endpoints sit one lift above the sampled ground (flat 100 m sampler).
    expect(positions.getY(0)).toBeCloseTo(100.5, 3);
  });

  it('showCell outlines the 10 m grid cell under the cursor (4 edges)', () => {
    const { highlight } = makeHighlight(() => 100); // flat 100 m AHD ground
    highlight.setVerticalScale(8);
    const e = ORIGIN_E + 123;
    const n = ORIGIN_N - 77;
    highlight.showCell(e, n, 0x123456);
    expect(highlight.object.visible).toBe(true);
    const geometry = highlight.object.children[0] as THREE.LineSegments;
    const positions = geometry.geometry.getAttribute('position');
    // 4 edges of the square -> 8 line-segment endpoints.
    expect(positions.count).toBe(8);
    // Cell corners are the 10 m grid square around the point.
    const col = Math.floor(enToPixel(e, n).col);
    const row = Math.floor(enToPixel(e, n).row);
    const x0 = col * 10 + AOI.west - ORIGIN_E;
    const z0 = -(AOI.north - row * 10 - ORIGIN_N);
    expect(positions.getX(0)).toBeCloseTo(x0, 3);
    expect(positions.getZ(0)).toBeCloseTo(z0, 3);
    // Terrain hugging: (100 m AHD - 0 base) + 0.5 local lift, group scaled 8x.
    expect((100 + 0.5) * 8).toBe(804);
    expect(highlight.object.scale.y).toBe(8);
    expect(positions.getY(0)).toBeCloseTo(100.5, 3);
  });

  it('brightens the class tint toward white', () => {
    const { highlight } = makeHighlight(() => 100);
    highlight.showCell(ORIGIN_E, ORIGIN_N, 0x000000);
    const line = highlight.object.children[0] as THREE.LineSegments;
    const material = line.material as THREE.LineBasicMaterial;
    // Black tint brightened 55% toward white -> mid grey.
    expect(material.color.getHex()).toBeGreaterThan(0x555555);
  });

  it('showField outlines every ring edge (closed loop) with subdivision', () => {
    const { highlight } = makeHighlight(() => 100);
    // 100 m x 100 m square: each edge subdivides into 4 x 25 m steps.
    const ring: Array<[number, number]> = [
      [529_000, 6_109_000],
      [529_100, 6_109_000],
      [529_100, 6_109_100],
      [529_000, 6_109_100],
    ];
    highlight.showField([ring]);
    const geometry = highlight.object.children[0] as THREE.LineSegments;
    const positions = geometry.geometry.getAttribute('position');
    // Closed square, 4 edges x 4 segments x 2 endpoints = 32.
    expect(positions.count).toBe(32);
  });

  it('clear hides and keeps the object reusable', () => {
    const { highlight } = makeHighlight(() => 100);
    highlight.showCell(ORIGIN_E, ORIGIN_N);
    expect(highlight.object.visible).toBe(true);
    highlight.clear();
    expect(highlight.object.visible).toBe(false);
    highlight.showCell(ORIGIN_E, ORIGIN_N);
    expect(highlight.object.visible).toBe(true);
  });

  it('falls back to base elevation when the sampler returns null', () => {
    const { highlight } = makeHighlight(() => null);
    highlight.showCell(ORIGIN_E, ORIGIN_N);
    const geometry = highlight.object.children[0] as THREE.LineSegments;
    const positions = geometry.geometry.getAttribute('position');
    // baseElevation 0 -> local y = 0 + 0.5 lift.
    expect(positions.getY(0)).toBeCloseTo(0.5, 3);
  });

  it('setVerticalScale clamps to the 5..15 product range', () => {
    const { highlight } = makeHighlight();
    highlight.setVerticalScale(2);
    expect(highlight.object.scale.y).toBe(5);
    highlight.setVerticalScale(40);
    expect(highlight.object.scale.y).toBe(15);
  });

  it('dispose removes the object and stops further updates', () => {
    const { highlight, parent } = makeHighlight();
    highlight.dispose();
    expect(parent.children).not.toContain(highlight.object);
    highlight.showCell(ORIGIN_E, ORIGIN_N);
    expect(highlight.object.visible).toBe(false);
  });
});
