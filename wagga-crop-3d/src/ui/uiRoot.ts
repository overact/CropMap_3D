/**
 * DataLayerUi: aggregates the control panel, the right info column (hover
 * readout + legend), the class hover tooltip, inspector panel, about dialog
 * and the performance readout into one mount + dispose surface, and exposes
 * the App-facing events (base view, toggles, sliders) via a small typed
 * emitter. Data-layer-owned behaviour (classification view, legend, render
 * profile, exaggeration → picking) is wired internally.
 */

import './style.css';
import type {
  LegendData,
  OverlayBaseView,
  RenderProfile,
  ThematicViewMode,
} from '../types';
import type { ClassificationLayer } from '../layers/ClassificationLayer';
import type {
  RenderProfileManager,
  RenderProfileState,
} from '../capabilities/RenderProfileManager';
import { mountControlPanel, type ControlPanelHandle, type LayerToggleName } from './panel';
import type { CropGroup } from '../crops/CropGeometryFactory';
import { mountLegend, type LegendHandle } from './legend';
import { mountInfoColumn, type InfoColumnHandle } from './infoColumn';
import { mountClassTooltip, type ClassTooltipHandle } from './classTooltip';
import { mountInspectorPanel, type InspectorPanelHandle } from './inspectorPanel';
import { mountAboutPanel, type AboutPanelHandle } from './aboutPanel';
import { mountStatusBar, updateStatusBar } from './statusBar';

export interface PerformanceSnapshot {
  /** Frames per second (measured by the app's render loop). */
  fps?: number;
  /** renderer.info.render.calls. */
  drawCalls?: number;
  /** renderer.info.render.triangles. */
  triangles?: number;
  /** Number of loaded terrain tiles (app counter). */
  loadedTiles?: number;
}

export interface UiEventMap {
  baseView: OverlayBaseView;
  terrainScale: number;
  cropExaggeration: number;
  cropDensity: number;
  toggleTerrain: boolean;
  toggleCropClusters: boolean;
  toggleFieldBoundaries: boolean;
  /** Per-class instance-layer toggle (payload mirrors the manager API). */
  toggleCropGroup: { group: CropGroup; enabled: boolean };
  cropMarkerDensity: number;
  cropMarkerSize: number;
  cropColorIntensity: number;
}

export interface DataLayerUiOptions {
  classification: ClassificationLayer;
  profileManager: RenderProfileManager;
  /** Element the panels mount into (defaults to document.body). */
  container?: HTMLElement;
  initial?: {
    baseView?: OverlayBaseView;
    terrainScale?: number;
    cropExaggeration?: number;
    overlayOpacity?: number;
    cropDensity?: number;
    cropGroups?: Partial<Record<CropGroup, boolean>>;
    cropMarkerDensity?: number;
    cropMarkerSize?: number;
    cropColorIntensity?: number;
    layers?: Partial<Record<LayerToggleName, boolean>>;
  };
  /** Mount the bottom status bar too (default true). */
  statusBar?: boolean;
  /** Thematic year shown in the status bar (default 2021). */
  thematicYear?: number;
}

export interface DataLayerUi {
  /** Fixed overlay root holding every panel (pointer-events pass through). */
  root: HTMLElement;
  panel: ControlPanelHandle;
  /** Right-hand info column (hover readout + legend). */
  info: InfoColumnHandle;
  /** Cursor-following class tooltip (hidden until a hover pick succeeds). */
  classTooltip: ClassTooltipHandle;
  legend: LegendHandle;
  inspector: InspectorPanelHandle;
  about: AboutPanelHandle;
  perf: HTMLElement;
  /** Feed the performance readout from the render loop. */
  setPerformance(snapshot: PerformanceSnapshot): void;
  /** Currently selected base view (kept in sync with the panel). */
  getBaseView(): OverlayBaseView;
  /** Programmatically update crop exaggeration and all linked labels/events. */
  setCropExaggeration(value: number): void;
  /** Programmatically update crop density and its linked event. */
  setCropDensity(value: number): void;
  /** Programmatically update a per-class crop layer toggle and its event. */
  setCropGroupEnabled(group: CropGroup, enabled: boolean): void;
  /** Programmatically update the far-marker density slider and its event. */
  setCropMarkerDensity(value: number): void;
  /** Programmatically update the marker size slider and its event. */
  setCropMarkerSize(value: number): void;
  /** Programmatically update the colour intensity slider and its event. */
  setCropColorIntensity(value: number): void;
  /** Programmatically update the classification overlay and control. */
  setOverlayOpacity(value: number): void;
  on<K extends keyof UiEventMap>(
    event: K,
    handler: (value: UiEventMap[K]) => void,
  ): () => void;
  dispose(): void;
}

export function mountDataLayerUi(options: DataLayerUiOptions): DataLayerUi {
  const { classification, profileManager } = options;
  const container = options.container ?? document.body;
  const profileState: RenderProfileState = profileManager.getState();

  const root = document.createElement('div');
  root.className = 'wc-ui-root';
  container.appendChild(root);

  // Mobile panel toggle (CSS hides it on wide screens).
  const panelToggle = document.createElement('button');
  panelToggle.type = 'button';
  panelToggle.className = 'wc-btn wc-panel-toggle';
  panelToggle.textContent = '☰ Controls';
  panelToggle.setAttribute('aria-controls', 'wc-panel-main');
  panelToggle.setAttribute('aria-expanded', 'true');
  root.appendChild(panelToggle);

  const events = new Map<keyof UiEventMap, Set<(value: never) => void>>();
  const emit = <K extends keyof UiEventMap>(event: K, value: UiEventMap[K]): void => {
    for (const handler of events.get(event) ?? []) {
      (handler as (v: UiEventMap[K]) => void)(value);
    }
  };

  const unsubs: Array<() => void> = [];
  let currentExaggeration = options.initial?.cropExaggeration ?? 1;
  let currentBaseView: OverlayBaseView = options.initial?.baseView ?? 'rgb';

  const panel = mountControlPanel(
    root,
    {
      baseView: (view) => {
        currentBaseView = view;
        emit('baseView', view);
      },
      viewMode: (mode) => classification.setView(mode),
      fieldAggregation: (enabled) => classification.setFieldAggregation(enabled),
      layerToggle: (name, visible) => {
        const map: Record<
          LayerToggleName,
          'toggleTerrain' | 'toggleCropClusters' | 'toggleFieldBoundaries'
        > = {
          terrain: 'toggleTerrain',
          cropClusters: 'toggleCropClusters',
          fieldBoundaries: 'toggleFieldBoundaries',
        };
        emit(map[name], visible);
      },
      renderProfile: (profile) => profileManager.setProfile(profile),
      terrainScale: (value) => emit('terrainScale', value),
      cropExaggeration: (value) => {
        currentExaggeration = value;
        const bar = document.getElementById('wagga-status-bar');
        if (bar) updateStatusBar(bar, { cropExaggeration: value });
        emit('cropExaggeration', value);
      },
      overlayOpacity: (value) => classification.setOverlayOpacity(value),
      cropDensity: (value) => emit('cropDensity', value),
      cropGroupToggle: (group, enabled) => emit('toggleCropGroup', { group, enabled }),
      cropMarkerDensity: (value) => emit('cropMarkerDensity', value),
      cropMarkerSize: (value) => emit('cropMarkerSize', value),
      cropColorIntensity: (value) => emit('cropColorIntensity', value),
      aboutRequested: () => about.open(),
    },
    {
      baseView: currentBaseView,
      viewMode: classification.getOverlayState().view,
      profile: profileState.requested,
      terrainScale: options.initial?.terrainScale,
      cropExaggeration: options.initial?.cropExaggeration,
      overlayOpacity:
        options.initial?.overlayOpacity ?? classification.getOverlayState().overlayOpacity,
      cropDensity: options.initial?.cropDensity,
      cropGroups: options.initial?.cropGroups,
      cropMarkerDensity: options.initial?.cropMarkerDensity,
      cropMarkerSize: options.initial?.cropMarkerSize,
      cropColorIntensity: options.initial?.cropColorIntensity,
      fieldAggregation: classification.isFieldAggregationEnabled(),
      layers: options.initial?.layers,
    },
  );
  panel.root.id = 'wc-panel-main';

  // On narrow viewports the panel covers the map; start collapsed so the
  // scene stays visible and the toggle button is reachable.
  if (typeof window !== 'undefined' && window.matchMedia('(max-width: 720px)').matches) {
    panel.root.classList.add('is-mobile-hidden');
    panelToggle.setAttribute('aria-expanded', 'false');
  }

  panelToggle.addEventListener('click', () => {
    const hidden = panel.root.classList.toggle('is-mobile-hidden');
    panelToggle.setAttribute('aria-expanded', String(!hidden));
  });

  /* --- info column: hover readout + legend (driven by ClassificationLayer) - */
  const info = mountInfoColumn(root);
  const classTooltip = mountClassTooltip(root);
  const legend = mountLegend(info.legendSlot, classification.getLegend());
  unsubs.push(
    classification.on('legendChange', (data) => legend.update(data as LegendData)),
    classification.on('viewChange', (mode) => panel.setViewMode(mode as ThematicViewMode)),
    classification.on('fieldAggregationChange', (enabled) =>
      panel.setFieldAggregation(enabled as boolean),
    ),
  );

  /* --- inspector + about -------------------------------------------------- */
  const inspector = mountInspectorPanel(root);
  const about = mountAboutPanel(root);

  /* --- performance readout ------------------------------------------------ */
  const perf = document.createElement('div');
  perf.className = 'wc-perf';
  perf.setAttribute('role', 'status');
  perf.setAttribute('aria-label', 'Performance readout');
  const perfValues: Record<string, string> = {
    fps: '—',
    calls: '—',
    tris: '—',
    tiles: '—',
  };
  const renderPerf = (): void => {
    perf.replaceChildren();
    const defs: ReadonlyArray<readonly [string, string]> = [
      ['fps', `${perfValues['fps'] ?? '—'} fps`],
      ['calls', `${perfValues['calls'] ?? '—'} calls`],
      ['tris', `${perfValues['tris'] ?? '—'} tris`],
      ['tiles', `${perfValues['tiles'] ?? '—'} tiles`],
    ];
    for (const [key, text] of defs) {
      const span = document.createElement('span');
      span.dataset.perf = key;
      span.textContent = text;
      perf.appendChild(span);
    }
  };
  renderPerf();
  root.appendChild(perf);

  /* --- status bar ---------------------------------------------------------- */
  if (options.statusBar !== false) {
    mountStatusBar({
      thematicYear: options.thematicYear ?? 2021,
      profile: profileState.resolved,
      cropExaggeration: currentExaggeration,
    });
  }

  /* --- profile changes → panel + status bar -------------------------------- */
  unsubs.push(
    profileManager.onChange((nextState: RenderProfileState) => {
      panel.setRenderProfile(nextState.requested);
      const bar = document.getElementById('wagga-status-bar');
      if (bar) {
        updateStatusBar(bar, { profile: nextState.resolved });
      }
    }),
  );

  return {
    root,
    panel,
    info,
    classTooltip,
    legend,
    inspector,
    about,
    perf,
    setPerformance(snapshot: PerformanceSnapshot): void {
      if (snapshot.fps !== undefined) {
        perfValues['fps'] = Number.isFinite(snapshot.fps) ? snapshot.fps.toFixed(0) : '—';
      }
      if (snapshot.drawCalls !== undefined) {
        perfValues['calls'] = String(snapshot.drawCalls);
      }
      if (snapshot.triangles !== undefined) {
        perfValues['tris'] =
          snapshot.triangles >= 1000
            ? `${(snapshot.triangles / 1000).toFixed(0)}k`
            : String(snapshot.triangles);
      }
      if (snapshot.loadedTiles !== undefined) {
        perfValues['tiles'] = String(snapshot.loadedTiles);
      }
      renderPerf();
    },
    getBaseView(): OverlayBaseView {
      return currentBaseView;
    },
    setCropExaggeration(value: number): void {
      currentExaggeration = value;
      panel.setCropExaggeration(value);
      const bar = document.getElementById('wagga-status-bar');
      if (bar) updateStatusBar(bar, { cropExaggeration: value });
      emit('cropExaggeration', value);
    },
    setCropDensity(value: number): void {
      panel.setCropDensity(value);
      emit('cropDensity', value);
    },
    setCropGroupEnabled(group: CropGroup, enabled: boolean): void {
      panel.setCropGroupEnabled(group, enabled);
      emit('toggleCropGroup', { group, enabled });
    },
    setCropMarkerDensity(value: number): void {
      panel.setCropMarkerDensity(value);
      emit('cropMarkerDensity', value);
    },
    setCropMarkerSize(value: number): void {
      panel.setCropMarkerSize(value);
      emit('cropMarkerSize', value);
    },
    setCropColorIntensity(value: number): void {
      panel.setCropColorIntensity(value);
      emit('cropColorIntensity', value);
    },
    setOverlayOpacity(value: number): void {
      classification.setOverlayOpacity(value);
      panel.setOverlayOpacity(value);
    },
    on<K extends keyof UiEventMap>(event: K, handler: (value: UiEventMap[K]) => void): () => void {
      let set = events.get(event);
      if (!set) {
        set = new Set();
        events.set(event, set);
      }
      set.add(handler as (value: never) => void);
      return () => {
        set?.delete(handler as (value: never) => void);
      };
    },
    dispose() {
      for (const unsub of unsubs) {
        unsub();
      }
      events.clear();
      panel.dispose();
      classTooltip.dispose();
      legend.dispose();
      info.dispose();
      inspector.dispose();
      about.dispose();
      perf.remove();
      panelToggle.remove();
      document.getElementById('wagga-status-bar')?.remove();
      root.remove();
    },
  };
}
