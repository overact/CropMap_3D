/**
 * PickingController immediate-hide signal (tooltip flicker fix): presses,
 * pointer leave and disabling must notify hover UI right away, while plain
 * hover misses stay on the onHover(null) path (consumers apply a grace
 * period there).
 */

import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { PickingController } from '../../src/picking/PickingController';
import { DataInspector } from '../../src/picking/DataInspector';

function makeController(): PickingController {
  // EventTarget has addEventListener — all PickingController needs to attach.
  const domElement = new EventTarget() as unknown as HTMLElement;
  return new PickingController({
    terrainGroup: new THREE.Group(),
    camera: new THREE.PerspectiveCamera(),
    domElement,
    inspector: new DataInspector({
      thematic: { data: new Uint8ClampedArray(0), width: 0, height: 0 },
    }),
  });
}

/** White-box access to the internal pointer handlers (node has no PointerEvent). */
function handlers(controller: PickingController): {
  onPointerDown: (event: { button: number; clientX: number; clientY: number }) => void;
  onPointerLeave: () => void;
} {
  return controller as unknown as {
    onPointerDown: (event: { button: number; clientX: number; clientY: number }) => void;
    onPointerLeave: () => void;
  };
}

describe('PickingController onHide', () => {
  it('fires on pointer down (drag/click starts → tooltip steps aside now)', () => {
    const controller = makeController();
    const onHide = vi.fn();
    controller.onHide(onHide);
    handlers(controller).onPointerDown({ button: 0, clientX: 12, clientY: 34 });
    expect(onHide).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('fires on pointer leave', () => {
    const controller = makeController();
    const onHide = vi.fn();
    controller.onHide(onHide);
    handlers(controller).onPointerLeave();
    expect(onHide).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('fires when the controller is disabled', () => {
    const controller = makeController();
    const onHide = vi.fn();
    controller.onHide(onHide);
    controller.setEnabled(false);
    expect(onHide).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it('does not fire for a hover miss (grace period territory)', () => {
    const controller = makeController();
    const onHide = vi.fn();
    controller.onHide(onHide);
    // Hover picks over an empty group resolve to null misses via onHover;
    // the hide signal must stay silent for those.
    const onHover = vi.fn();
    controller.onHover(onHover);
    const miss = controller.pickAtNormalized(0, 0);
    expect(miss).toBeNull();
    expect(onHover).not.toHaveBeenCalled(); // pickAtNormalized is direct, not throttled
    expect(onHide).not.toHaveBeenCalled();
    controller.dispose();
  });

  it('unsubscribe stops the notifications', () => {
    const controller = makeController();
    const onHide = vi.fn();
    const off = controller.onHide(onHide);
    off();
    handlers(controller).onPointerLeave();
    expect(onHide).not.toHaveBeenCalled();
    controller.dispose();
  });
});
