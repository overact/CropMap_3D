import * as THREE from "three";
import {
  CROP_CLASS_REGISTRY,
  CROP_HEIGHTS_M,
  buildCropModels,
  type CropGroup,
  type CropModelSet,
} from "./CropGeometryFactory";

export interface CropShowcaseOptions {
  onVisualChange?: () => void;
}

/**
 * Catalogue order: map classes first, then catalogue-only styles. Labels and
 * notes come straight from the registry so the catalogue can never drift from
 * the class definitions (goal §16.3 amendment).
 */
export const CROP_SHOWCASE_ENTRIES: ReadonlyArray<{
  group: CropGroup;
  label: string;
  note: string;
}> = (Object.keys(CROP_CLASS_REGISTRY) as CropGroup[]).map((group) => ({
  group,
  label: CROP_CLASS_REGISTRY[group].label,
  note: CROP_CLASS_REGISTRY[group].note,
}));

/** Common display height in the catalogue so silhouettes compare fairly. */
const CATALOGUE_DISPLAY_HEIGHT_M = 2.2;

/** Explicit, non-geospatial crop model catalogue for visually comparing styles. */
export class CropShowcase {
  readonly root = new THREE.Group();
  private models: CropModelSet;
  private enabled = false;
  private disposed = false;
  private panel: HTMLElement | null = null;
  private baseGeometry: THREE.BufferGeometry | null = null;
  private baseMaterial: THREE.Material | null = null;
  private readonly onVisualChange?: () => void;

  constructor(options: CropShowcaseOptions = {}) {
    this.onVisualChange = options.onVisualChange;
    this.models = buildCropModels(false);
    this.root.name = "crop-model-showcase";
    this.root.visible = false;
    this.root.frustumCulled = false;
    this.buildScene();
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.root.visible = enabled;
    if (enabled) this.mountPanel();
    else this.unmountPanel();
    this.onVisualChange?.();
  }

  setLowPower(lowPower: boolean): void {
    const next = buildCropModels(lowPower);
    const previous = this.models;
    this.models = next;
    this.root.clear();
    this.disposeBase();
    this.buildScene();
    previous.dispose();
    this.onVisualChange?.();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unmountPanel();
    this.root.clear();
    this.disposeBase();
    this.models.dispose();
  }

  private buildScene(): void {
    const baseMaterial = new THREE.MeshLambertMaterial({ color: 0x294231, flatShading: true });
    const baseGeometry = new THREE.CylinderGeometry(0.58, 0.68, 0.12, 12);
    baseGeometry.translate(0, -0.06, 0);
    this.baseGeometry = baseGeometry;
    this.baseMaterial = baseMaterial;
    const count = CROP_SHOWCASE_ENTRIES.length;
    for (let i = 0; i < count; i += 1) {
      const entry = CROP_SHOWCASE_ENTRIES[i]!;
      const slot = new THREE.Group();
      slot.position.set((i - (count - 1) / 2) * 2.6, 0, 0);
      const base = new THREE.Mesh(baseGeometry, baseMaterial);
      base.scale.setScalar(1.35);
      slot.add(base);
      const crop = new THREE.Mesh(
        this.models.near.get(entry.group)!,
        this.models.materials.get(entry.group)!,
      );
      // Normalise every class to the same display height for fair comparison.
      crop.scale.setScalar(CATALOGUE_DISPLAY_HEIGHT_M / CROP_HEIGHTS_M[entry.group]);
      crop.position.y = 0.03;
      slot.add(crop);
      this.root.add(slot);
    }
    // Position is authored near the field-focus camera target; App's catalogue
    // preset frames it directly. It is deliberately not tied to classification.
    this.root.position.set(4500, 0, -5500);
  }

  private disposeBase(): void {
    this.baseGeometry?.dispose();
    this.baseMaterial?.dispose();
    this.baseGeometry = null;
    this.baseMaterial = null;
  }

  private mountPanel(): void {
    if (this.panel) return;
    const panel = document.createElement("section");
    panel.className = "wc-crop-showcase-note";
    panel.dataset.testid = "crop-showcase-note";
    const title = document.createElement("strong");
    title.textContent = "Stylised crop model catalogue";
    panel.appendChild(title);
    const list = document.createElement("div");
    for (const entry of CROP_SHOWCASE_ENTRIES) {
      const item = document.createElement("span");
      item.textContent = `${entry.label}: ${entry.note}`;
      list.appendChild(item);
    }
    panel.appendChild(list);
    document.body.appendChild(panel);
    this.panel = panel;
  }

  private unmountPanel(): void {
    this.panel?.remove();
    this.panel = null;
  }
}
