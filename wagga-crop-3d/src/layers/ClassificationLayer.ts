/**
 * ClassificationLayer: owns the thematic view state (which classification
 * rendering is active), loads/validates the stats JSON assets and derives
 * legend data from them.
 *
 * Stats URLs (public/data/wagga-2021):
 *   stats/class_area.json       — zod-validated, drives legend areas/counts
 *   stats/crop_model_enable.json — zod-validated, drives dedicated-3D gating
 *
 * A missing stats asset degrades gracefully (legend without areas); a present
 * but malformed asset throws a readable error from load().
 */

import type { ZodType } from 'zod';
import type { LegendData, ThematicViewMode } from '../types';
import { CLASSIFICATION_YEAR } from './aoi';
import {
  ClassAreaStatsSchema,
  CropModelEnableSchema,
  buildLegend,
  parseJsonWithSchema,
  type ClassAreaStats,
  type CropModelEnable,
} from './stats';

export interface ClassificationLayerOptions {
  /** Base URL ending in '/'; defaults to <BASE_URL>data/wagga-<year>/. */
  baseUrl?: string;
  year?: number;
  /** Initial view mode (default 'display'). */
  view?: ThematicViewMode;
  /** Initial overlay opacity 0..1 (default 0.85). */
  overlayOpacity?: number;
  /** Injected stats for tests / offline use (skips fetching). */
  stats?: ClassAreaStats | null;
  modelEnable?: CropModelEnable | null;
}

export interface OverlayViewState {
  view: ThematicViewMode;
  overlayOpacity: number;
  confidenceModulation: boolean;
}

export type ClassificationEvent =
  | 'viewChange'
  | 'legendChange'
  | 'fieldAggregationChange'
  | 'overlayStateChange';

type Listener<T> = (payload: T) => void;

/**
 * Builds the stats base URL (Vite base-relative, so GitHub-Pages subpaths
 * keep working).
 */
export function defaultClassificationBaseUrl(year: number = CLASSIFICATION_YEAR): string {
  const base = import.meta.env?.BASE_URL ?? '/';
  return `${base}data/wagga-${year}/`;
}

export class ClassificationLayer {
  private viewState: OverlayViewState;
  private fieldAggregation: boolean;
  private stats: ClassAreaStats | null;
  private modelEnable: CropModelEnable | null;
  private legendCache: LegendData;
  private readonly baseUrl: string;
  private readonly year: number;
  private readonly listeners = new Map<ClassificationEvent, Set<Listener<unknown>>>();
  private disposed = false;

  constructor(options: ClassificationLayerOptions = {}) {
    this.viewState = {
      view: options.view ?? 'display',
      overlayOpacity: options.overlayOpacity ?? 0.85,
      confidenceModulation: false,
    };
    this.fieldAggregation = false;
    this.stats = options.stats ?? null;
    this.modelEnable = options.modelEnable ?? null;
    this.legendCache = buildLegend(this.viewState.view, this.stats, this.modelEnable);
    this.year = options.year ?? CLASSIFICATION_YEAR;
    this.baseUrl = options.baseUrl ?? defaultClassificationBaseUrl(this.year);
  }

  /**
   * Loads stats/class_area.json + stats/crop_model_enable.json.
   * - HTTP 404 / network failure: degrades to a legend without areas.
   * - Malformed JSON: throws a readable Error (asset name + reason).
   */
  async load(): Promise<void> {
    this.stats = await this.loadStats<ClassAreaStats>(
      `${this.baseUrl}stats/class_area.json`,
      ClassAreaStatsSchema,
      'stats/class_area.json',
    );
    this.modelEnable = await this.loadStats<CropModelEnable>(
      `${this.baseUrl}stats/crop_model_enable.json`,
      CropModelEnableSchema,
      'stats/crop_model_enable.json',
    );
    // Rebuild the cached legend against the freshly arrived stats. Without
    // this, getLegend() kept returning the stats-less cache built in the
    // constructor (every areaKm2 null) until the user manually switched view
    // modes — the hover tooltip/readout showed "Area: —" for every class.
    this.legendCache = buildLegend(this.viewState.view, this.stats, this.modelEnable);
    this.emit('legendChange', this.getLegend());
  }

  private async loadStats<T>(
    url: string,
    schema: ZodType<T>,
    source: string,
  ): Promise<T | null> {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        console.warn(`[wagga-crop-3d] ${source} unavailable (HTTP ${response.status}); legend degrades without areas.`);
        return null;
      }
      return parseJsonWithSchema(await response.text(), schema, source);
    } catch (error) {
      if (error instanceof TypeError) {
        // fetch itself failed (offline / file://); degrade gracefully.
        console.warn(`[wagga-crop-3d] ${source} could not be fetched: ${error.message}`);
        return null;
      }
      throw error;
    }
  }

  /** Current view mode + overlay parameters. */
  getOverlayState(): Readonly<OverlayViewState> {
    return this.viewState;
  }

  /** Switches the thematic view mode and refreshes the legend. */
  setView(mode: ThematicViewMode): void {
    if (this.viewState.view === mode) {
      return;
    }
    this.viewState.view = mode;
    this.legendCache = buildLegend(mode, this.stats, this.modelEnable);
    this.emit('viewChange', mode);
    this.emit('legendChange', this.legendCache);
  }

  /** Legend rows for the current (or given) view mode. */
  getLegend(mode?: ThematicViewMode): LegendData {
    if (mode === undefined || mode === this.viewState.view) {
      return this.legendCache;
    }
    return buildLegend(mode, this.stats, this.modelEnable);
  }

  /** Overlay opacity 0..1 (affects both the shader and 2D compositor). */
  setOverlayOpacity(opacity: number): void {
    this.viewState.overlayOpacity = Math.min(1, Math.max(0, opacity));
    this.emit('overlayStateChange', this.viewState.overlayOpacity);
  }

  /** Toggles confidence modulation of the overlay alpha. */
  setConfidenceModulation(enabled: boolean): void {
    this.viewState.confidenceModulation = enabled;
    this.emit('overlayStateChange', this.viewState.overlayOpacity);
  }

  /**
   * Field-patch aggregation toggle: when on, crop classes are aggregated per
   * AI-derived field polygon (FieldLayer patch mode) instead of per pixel.
   */
  setFieldAggregation(enabled: boolean): void {
    if (this.fieldAggregation === enabled) {
      return;
    }
    this.fieldAggregation = enabled;
    this.emit('fieldAggregationChange', enabled);
  }

  isFieldAggregationEnabled(): boolean {
    return this.fieldAggregation;
  }

  /** Parsed stats (null until load() succeeds with data present). */
  getStats(): Readonly<ClassAreaStats> | null {
    return this.stats;
  }

  getModelEnable(): Readonly<CropModelEnable> | null {
    return this.modelEnable;
  }

  /** True when crop_model_enable.json grants `label` a dedicated 3D model. */
  hasDedicated3dModel(label: string): boolean {
    return this.modelEnable?.[label]?.dedicated_3d_model ?? false;
  }

  on(event: ClassificationEvent, listener: Listener<unknown>): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  private emit(event: ClassificationEvent, payload: unknown): void {
    if (this.disposed) {
      return;
    }
    for (const listener of this.listeners.get(event) ?? []) {
      listener(payload);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
  }
}
