/**
 * LayerController: minimal lifecycle registry for viewer layers (terrain,
 * field, crop-cluster…). Layers are addressed by name and can contribute
 * per-frame work; disposal is idempotent.
 */

import type * as THREE from 'three';

/** Contract every viewer layer implements (terrain layer included). */
export interface Layer {
  /** Unique layer name (e.g. 'terrain', 'fields'). */
  readonly name: string;
  /** Object added to the scene, when the layer renders one. */
  readonly object3D?: THREE.Object3D;
  /** Per-frame update hook (dt in seconds). */
  update?(dt: number): void;
  /** Visibility flag used by the UI toggles. */
  setVisible?(visible: boolean): void;
  isVisible?(): boolean;
  /** Releases GPU/DOM resources; must be idempotent. */
  dispose(): void;
}

export class LayerController {
  private readonly layers = new Map<string, Layer>();
  private disposed = false;

  add(layer: Layer): void {
    if (this.layers.has(layer.name)) {
      this.remove(layer.name);
    }
    this.layers.set(layer.name, layer);
  }

  get(name: string): Layer | undefined {
    return this.layers.get(name);
  }

  has(name: string): boolean {
    return this.layers.has(name);
  }

  list(): readonly Layer[] {
    return [...this.layers.values()];
  }

  remove(name: string): boolean {
    const layer = this.layers.get(name);
    if (!layer) {
      return false;
    }
    this.layers.delete(name);
    layer.dispose();
    return true;
  }

  setVisible(name: string, visible: boolean): boolean {
    const layer = this.layers.get(name);
    if (!layer?.setVisible) {
      return false;
    }
    layer.setVisible(visible);
    return true;
  }

  isVisible(name: string): boolean {
    return this.layers.get(name)?.isVisible?.() ?? false;
  }

  /** Runs every registered layer's update hook. */
  update(dt: number): void {
    if (this.disposed) {
      return;
    }
    for (const layer of this.layers.values()) {
      layer.update?.(dt);
    }
  }

  /** Disposes and clears every layer (idempotent). */
  disposeAll(): void {
    for (const layer of this.layers.values()) {
      layer.dispose();
    }
    this.layers.clear();
    this.disposed = true;
  }
}
