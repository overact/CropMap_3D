/**
 * Control panel: the left dark-glass panel with Base view / Classification /
 * 3D toggles / Settings sections and the About button. The map legend lives
 * in the right info column (see infoColumn.ts).
 *
 * Vanilla DOM, fully keyboard accessible (native inputs + labels, focus
 * outlines in CSS), mobile-tolerable (collapsible, media queries in CSS).
 */

import type { OverlayBaseView, RenderProfile, ThematicViewMode } from '../types';
import { CROP_CLASS_REGISTRY, MAP_LAYER_GROUPS, type CropGroup } from '../crops/CropGeometryFactory';

export type LayerToggleName = 'terrain' | 'cropClusters' | 'fieldBoundaries';

export interface ControlPanelHandlers {
  baseView(view: OverlayBaseView): void;
  viewMode(mode: ThematicViewMode): void;
  fieldAggregation(enabled: boolean): void;
  layerToggle(name: LayerToggleName, visible: boolean): void;
  renderProfile(profile: RenderProfile): void;
  terrainScale(value: number): void;
  cropExaggeration(value: number): void;
  overlayOpacity(value: number): void;
  cropDensity(value: number): void;
  cropGroupToggle(group: CropGroup, enabled: boolean): void;
  cropMarkerDensity(value: number): void;
  cropMarkerSize(value: number): void;
  cropColorIntensity(value: number): void;
  aboutRequested(): void;
}

export interface ControlPanelInitial {
  baseView?: OverlayBaseView;
  viewMode?: ThematicViewMode;
  profile?: RenderProfile;
  terrainScale?: number;
  cropExaggeration?: number;
  overlayOpacity?: number;
  cropDensity?: number;
  /** Per-class instance-layer visibility (defaults from CROP_CLASS_REGISTRY). */
  cropGroups?: Partial<Record<CropGroup, boolean>>;
  cropMarkerDensity?: number;
  cropMarkerSize?: number;
  cropColorIntensity?: number;
  fieldAggregation?: boolean;
  layers?: Partial<Record<LayerToggleName, boolean>>;
}

export interface ControlPanelHandle {
  root: HTMLElement;
  setBaseView(view: OverlayBaseView): void;
  setViewMode(mode: ThematicViewMode): void;
  setRenderProfile(profile: RenderProfile): void;
  setFieldAggregation(enabled: boolean): void;
  setTerrainScale(value: number): void;
  setCropExaggeration(value: number): void;
  setOverlayOpacity(value: number): void;
  setCropDensity(value: number): void;
  setCropGroupEnabled(group: CropGroup, enabled: boolean): void;
  setCropMarkerDensity(value: number): void;
  setCropMarkerSize(value: number): void;
  setCropColorIntensity(value: number): void;
  setLayerVisible(name: LayerToggleName, visible: boolean): void;
  dispose(): void;
}

const VIEW_MODES: ReadonlyArray<readonly [ThematicViewMode, string]> = [
  ['display', 'Display classes'],
  ['cropland', 'Cropland (binary)'],
  ['coarse', 'Coarse classes'],
];

const VIEW_MODES_ADVANCED: ReadonlyArray<readonly [ThematicViewMode, string]> = [
  ['confidence', 'Confidence'],
  ['raw', 'Raw crop classes'],
];

const PROFILES: ReadonlyArray<readonly [RenderProfile, string]> = [
  ['AUTO', 'AUTO'],
  ['STANDARD', 'STANDARD'],
  ['LOW_POWER', 'LOW_PWR'],
];

let uidCounter = 0;
function uid(prefix: string): string {
  uidCounter += 1;
  return `wc-${prefix}-${uidCounter}`;
}

function section(body: HTMLElement, title: string): HTMLElement {
  const fieldset = document.createElement('fieldset');
  fieldset.className = 'wc-section';
  const legend = document.createElement('legend');
  legend.className = 'wc-section__title';
  legend.textContent = title;
  fieldset.appendChild(legend);
  body.appendChild(fieldset);
  return fieldset;
}

/** Collapsible group for less-used controls (closed by default). */
function detailsBlock(parent: HTMLElement, title: string): HTMLElement {
  const details = document.createElement('details');
  details.className = 'wc-details';
  const summary = document.createElement('summary');
  summary.className = 'wc-details__summary';
  summary.textContent = title;
  details.appendChild(summary);
  const content = document.createElement('div');
  content.className = 'wc-details__body';
  details.appendChild(content);
  parent.appendChild(details);
  return content;
}

function radioRow(
  parent: HTMLElement,
  group: string,
  value: string,
  label: string,
  checked: boolean,
  onChange: () => void,
): HTMLInputElement {
  const id = uid(group);
  const input = document.createElement('input');
  input.type = 'radio';
  input.className = 'wc-radio';
  input.name = group;
  input.id = id;
  input.value = value;
  input.checked = checked;
  input.addEventListener('change', onChange);

  const labelEl = document.createElement('label');
  labelEl.className = 'wc-radio__label';
  labelEl.htmlFor = id;

  const dot = document.createElement('span');
  dot.className = 'wc-radio__dot';
  dot.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = label;
  labelEl.append(dot, text);

  const row = document.createElement('div');
  row.className = 'wc-option-row';
  row.append(input, labelEl);
  parent.appendChild(row);
  return input;
}

function checkboxRow(
  parent: HTMLElement,
  id: string,
  label: string,
  checked: boolean,
  disabled: boolean,
  onChange: (checked: boolean) => void,
): HTMLInputElement {
  const labelEl = document.createElement('label');
  labelEl.className = 'wc-check';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.id = id;
  input.checked = checked;
  input.disabled = disabled;
  input.addEventListener('change', () => onChange(input.checked));
  const text = document.createElement('span');
  text.textContent = label;
  labelEl.append(input, text);
  parent.appendChild(labelEl);
  return input;
}

function slider(
  parent: HTMLElement,
  id: string,
  label: string,
  min: number,
  max: number,
  step: number,
  value: number,
  format: (v: number) => string,
  onInput: (v: number) => void,
): { input: HTMLInputElement; valueEl: HTMLOutputElement } {
  const wrap = document.createElement('div');
  wrap.className = 'wc-slider';

  const head = document.createElement('div');
  head.className = 'wc-slider__head';
  const labelEl = document.createElement('label');
  labelEl.className = 'wc-slider__label';
  labelEl.htmlFor = id;
  labelEl.textContent = label;
  const valueEl = document.createElement('output');
  valueEl.className = 'wc-slider__value';
  valueEl.textContent = format(value);
  head.append(labelEl, valueEl);

  const input = document.createElement('input');
  input.type = 'range';
  input.className = 'wc-range';
  input.id = id;
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  input.addEventListener('input', () => {
    const v = Number(input.value);
    valueEl.textContent = format(v);
    onInput(v);
  });

  wrap.append(head, input);
  parent.appendChild(wrap);
  return { input, valueEl };
}

export function mountControlPanel(
  mountRoot: HTMLElement,
  handlers: ControlPanelHandlers,
  initial: ControlPanelInitial = {},
): ControlPanelHandle {
  const baseView: OverlayBaseView = initial.baseView ?? 'rgb';
  const viewMode: ThematicViewMode = initial.viewMode ?? 'display';
  const profile: RenderProfile = initial.profile ?? 'AUTO';
  const layers: Partial<Record<LayerToggleName, boolean>> = initial.layers ?? {};

  const root = document.createElement('aside');
  root.className = 'wc-panel';
  root.setAttribute('aria-label', 'Viewer controls');

  const header = document.createElement('header');
  header.className = 'wc-panel__header';
  const title = document.createElement('h2');
  title.className = 'wc-panel__title';
  title.textContent = 'Wagga Crop 3D';
  const collapse = document.createElement('button');
  collapse.type = 'button';
  collapse.className = 'wc-btn wc-btn--icon wc-panel__collapse';
  collapse.setAttribute('aria-expanded', 'true');
  collapse.setAttribute('aria-label', 'Collapse control panel');
  collapse.textContent = '–';
  collapse.addEventListener('click', () => {
    const collapsed = root.classList.toggle('is-collapsed');
    collapse.setAttribute('aria-expanded', String(!collapsed));
    collapse.setAttribute('aria-label', collapsed ? 'Expand control panel' : 'Collapse control panel');
    collapse.textContent = collapsed ? '+' : '–';
  });
  header.append(title, collapse);
  root.appendChild(header);

  const body = document.createElement('div');
  body.className = 'wc-panel__body';
  root.appendChild(body);

  /* --- Base view ------------------------------------------------------- */
  const baseSection = section(body, 'Base view');
  const baseGroup = uid('baseview');
  const baseRadios = {
    rgb: radioRow(baseSection, baseGroup, 'rgb', 'Sentinel-2 RGB', baseView === 'rgb', () =>
      handlers.baseView('rgb'),
    ),
    hillshade: radioRow(
      baseSection,
      baseGroup,
      'rgb_hillshade',
      'RGB + hillshade',
      baseView === 'rgb_hillshade',
      () => handlers.baseView('rgb_hillshade'),
    ),
  };

  /* --- Classification --------------------------------------------------- */
  const classSection = section(body, 'Classification');
  const viewGroup = uid('viewmode');
  const viewRadios: Record<ThematicViewMode, HTMLInputElement> = {
    cropland: null as unknown as HTMLInputElement,
    coarse: null as unknown as HTMLInputElement,
    confidence: null as unknown as HTMLInputElement,
    raw: null as unknown as HTMLInputElement,
    display: null as unknown as HTMLInputElement,
  };
  for (const [mode, label] of VIEW_MODES) {
    viewRadios[mode] = radioRow(classSection, viewGroup, mode, label, mode === viewMode, () =>
      handlers.viewMode(mode),
    );
  }
  const advancedClass = detailsBlock(classSection, 'More classification');
  for (const [mode, label] of VIEW_MODES_ADVANCED) {
    viewRadios[mode] = radioRow(advancedClass, viewGroup, mode, label, mode === viewMode, () =>
      handlers.viewMode(mode),
    );
  }
  const patchAggId = uid('patchagg');
  const patchAggInput = checkboxRow(
    advancedClass,
    patchAggId,
    'Field-patch aggregation',
    initial.fieldAggregation ?? false,
    false,
    (checked) => handlers.fieldAggregation(checked),
  );

  /* --- 3D layers -------------------------------------------------------- */
  const layersSection = section(body, '3D layers');
  const layerIds: Record<LayerToggleName, string> = {
    terrain: uid('lyr'),
    cropClusters: uid('lyr'),
    fieldBoundaries: uid('lyr'),
  };
  const layerInputs: Partial<Record<LayerToggleName, HTMLInputElement>> = {};
  const layerDefs: ReadonlyArray<readonly [LayerToggleName, string]> = [
    ['terrain', 'Terrain'],
    ['cropClusters', 'Near crop clusters'],
    ['fieldBoundaries', 'Field boundaries'],
  ];
  for (const [name, label] of layerDefs) {
    layerInputs[name] = checkboxRow(
      layersSection,
      layerIds[name],
      label,
      layers[name] ?? true,
      false,
      (checked) => handlers.layerToggle(name, checked),
    );
  }

  /* --- Settings --------------------------------------------------------- */
  const settingsSection = section(body, 'Settings');

  const seg = document.createElement('div');
  seg.className = 'wc-seg';
  seg.setAttribute('role', 'group');
  seg.setAttribute('aria-label', 'Render profile');
  const segButtons = new Map<RenderProfile, HTMLButtonElement>();
  for (const [value, label] of PROFILES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'wc-seg__btn';
    btn.textContent = label;
    btn.setAttribute('aria-pressed', String(value === profile));
    btn.addEventListener('click', () => handlers.renderProfile(value));
    segButtons.set(value, btn);
    seg.appendChild(btn);
  }
  settingsSection.appendChild(seg);

  const opacityCtrl = slider(
    settingsSection,
    uid('opacity'),
    'Overlay opacity',
    0,
    1,
    0.05,
    initial.overlayOpacity ?? 0.85,
    (v) => `${Math.round(v * 100)}%`,
    (v) => handlers.overlayOpacity(v),
  );
  const terrainScaleCtrl = slider(
    settingsSection,
    uid('terrainScale'),
    'Terrain vertical scale',
    5,
    15,
    1,
    initial.terrainScale ?? 8,
    (v) => `${v.toFixed(1)}×`,
    (v) => handlers.terrainScale(v),
  );

  // Less-frequent crop controls live in a collapsed group so the default
  // panel stays focused on view, classification and layer toggles.
  const cropDetails = detailsBlock(settingsSection, 'Crop display');
  const exaggerationCtrl = slider(
    cropDetails,
    uid('exag'),
    'Crop height exaggeration',
    1,
    10,
    0.5,
    initial.cropExaggeration ?? 1,
    (v) => `${v.toFixed(1)}×`,
    (v) => handlers.cropExaggeration(v),
  );
  const densityCtrl = slider(
    cropDetails,
    uid('density'),
    'Crop density',
    0,
    1,
    0.1,
    initial.cropDensity ?? 0.5,
    (v) => `${Math.round(v * 100)}%`,
    (v) => handlers.cropDensity(v),
  );

  // Per-class crop instance layers, driven by the crop-class registry (tree
  // ships default-off); the registry label is the single source of truth.
  const cropGroupSection = document.createElement('div');
  cropGroupSection.className = 'wc-check-group';
  cropGroupSection.setAttribute('role', 'group');
  cropGroupSection.setAttribute('aria-label', 'Per-class crop layers');
  const cropGroupCaption = document.createElement('span');
  cropGroupCaption.className = 'wc-check-group__caption';
  cropGroupCaption.textContent = 'Per-class crop layers';
  cropGroupSection.appendChild(cropGroupCaption);
  const cropGroupInputs = new Map<CropGroup, HTMLInputElement>();
  for (const group of MAP_LAYER_GROUPS) {
    cropGroupInputs.set(
      group,
      checkboxRow(
        cropGroupSection,
        uid('cropgroup'),
        CROP_CLASS_REGISTRY[group].label,
        initial.cropGroups?.[group] ?? CROP_CLASS_REGISTRY[group].defaultEnabled,
        false,
        (checked) => handlers.cropGroupToggle(group, checked),
      ),
    );
  }
  cropDetails.appendChild(cropGroupSection);

  const markerDensityCtrl = slider(
    cropDetails,
    uid('markerDensity'),
    'Far marker density',
    0,
    1,
    0.05,
    initial.cropMarkerDensity ?? 1,
    (v) => `${Math.round(v * 100)}%`,
    (v) => handlers.cropMarkerDensity(v),
  );
  const markerSizeCtrl = slider(
    cropDetails,
    uid('markerSize'),
    'Marker size',
    0.5,
    2.5,
    0.05,
    initial.cropMarkerSize ?? 1,
    (v) => `${v.toFixed(2)}×`,
    (v) => handlers.cropMarkerSize(v),
  );
  const colorIntensityCtrl = slider(
    cropDetails,
    uid('colorIntensity'),
    'Colour intensity',
    0,
    1,
    0.05,
    initial.cropColorIntensity ?? 1,
    (v) => `${Math.round(v * 100)}%`,
    (v) => handlers.cropColorIntensity(v),
  );

  /* --- Footer: about ---------------------------------------------------- */
  const aboutRow = document.createElement('div');
  aboutRow.className = 'wc-option-row';
  const aboutBtn = document.createElement('button');
  aboutBtn.type = 'button';
  aboutBtn.className = 'wc-btn';
  aboutBtn.textContent = 'About & attribution…';
  aboutBtn.setAttribute('data-testid', 'about-open');
  aboutBtn.addEventListener('click', () => handlers.aboutRequested());
  aboutRow.appendChild(aboutBtn);
  body.appendChild(aboutRow);

  /* --- data-testid contract (tests/README.md) --------------------------- */
  baseRadios.rgb.dataset.testid = 'base-rgb';
  baseRadios.hillshade.dataset.testid = 'base-hillshade';
  for (const [mode, el] of Object.entries(viewRadios)) {
    el.dataset.testid = `class-${mode}`;
  }
  patchAggInput.dataset.testid = 'mode-field';
  const toggleTestIds: Record<LayerToggleName, string> = {
    terrain: 'toggle-terrain',
    cropClusters: 'toggle-instances',
    fieldBoundaries: 'toggle-boundaries',
  };
  for (const [name, el] of Object.entries(layerInputs) as Array<[LayerToggleName, HTMLInputElement]>) {
    el.dataset.testid = toggleTestIds[name];
  }
  segButtons.get('AUTO')?.setAttribute('data-testid', 'profile-auto');
  segButtons.get('STANDARD')?.setAttribute('data-testid', 'profile-standard');
  segButtons.get('LOW_POWER')?.setAttribute('data-testid', 'profile-low');
  terrainScaleCtrl.input.dataset.testid = 'terrain-vscale';
  exaggerationCtrl.input.dataset.testid = 'crop-exaggeration';
  opacityCtrl.input.dataset.testid = 'overlay-opacity';
  densityCtrl.input.dataset.testid = 'crop-density';
  for (const [group, el] of cropGroupInputs) {
    el.dataset.testid = `crop-group-toggle-${group}`;
  }
  markerDensityCtrl.input.dataset.testid = 'crop-marker-density';
  markerSizeCtrl.input.dataset.testid = 'crop-marker-size';
  colorIntensityCtrl.input.dataset.testid = 'crop-color-intensity';

  mountRoot.appendChild(root);

  const setPressed = (profileValue: RenderProfile): void => {
    for (const [value, btn] of segButtons) {
      btn.setAttribute('aria-pressed', String(value === profileValue));
    }
  };

  return {
    root,
    setBaseView(view) {
      (view === 'rgb_hillshade' ? baseRadios.hillshade : baseRadios.rgb).checked = true;
    },
    setViewMode(mode) {
      viewRadios[mode].checked = true;
    },
    setRenderProfile(p) {
      setPressed(p);
    },
    setFieldAggregation(enabled) {
      patchAggInput.checked = enabled;
    },
    setTerrainScale(value) {
      terrainScaleCtrl.input.value = String(value);
      terrainScaleCtrl.valueEl.textContent = `${value.toFixed(1)}×`;
    },
    setCropExaggeration(value) {
      exaggerationCtrl.input.value = String(value);
      exaggerationCtrl.valueEl.textContent = `${value.toFixed(1)}×`;
    },
    setOverlayOpacity(value) {
      opacityCtrl.input.value = String(value);
      opacityCtrl.valueEl.textContent = `${Math.round(value * 100)}%`;
    },
    setCropDensity(value) {
      densityCtrl.input.value = String(value);
      densityCtrl.valueEl.textContent = `${Math.round(value * 100)}%`;
    },
    setCropGroupEnabled(group, enabled) {
      const input = cropGroupInputs.get(group);
      if (input) input.checked = enabled;
    },
    setCropMarkerDensity(value) {
      markerDensityCtrl.input.value = String(value);
      markerDensityCtrl.valueEl.textContent = `${Math.round(value * 100)}%`;
    },
    setCropMarkerSize(value) {
      markerSizeCtrl.input.value = String(value);
      markerSizeCtrl.valueEl.textContent = `${value.toFixed(2)}×`;
    },
    setCropColorIntensity(value) {
      colorIntensityCtrl.input.value = String(value);
      colorIntensityCtrl.valueEl.textContent = `${Math.round(value * 100)}%`;
    },
    setLayerVisible(name, visible) {
      const input = layerInputs[name];
      if (input) input.checked = visible;
    },
    dispose() {
      root.remove();
    },
  };
}
