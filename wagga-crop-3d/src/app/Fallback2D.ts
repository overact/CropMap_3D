/**
 * Fallback2D: full-AOI 2D canvas viewer shown when WebGL 2 is unavailable.
 *
 * Reuses the data subsystem end-to-end so the fallback is functional, not a
 * stub:
 *   - GlobalTextureManager loads RGB / hillshade / thematic + CPU decode,
 *   - composeToCanvas renders base + overlay (no shaders),
 *   - ClassificationLayer drives view mode / legend (stats with graceful 404),
 *   - DataInspector + FieldIndex answer click queries (pixel → easting/
 *     northing → inspector, same data the 3D picking shows),
 *   - legend / inspector / about / status bar UI modules are shared.
 *
 * Must never show a blank page: every async failure path renders a visible
 * message on top of a dark canvas backdrop.
 */

import {
  AOI,
  AOI_SIZE_M,
  CLASSIFICATION_YEAR,
} from '../layers/aoi';
import { GlobalTextureManager, composeToCanvas } from '../layers/GlobalTextureManager';
import { ClassificationLayer } from '../layers/ClassificationLayer';
import { FieldIndex } from '../picking/FieldIndex';
import { DataInspector } from '../picking/DataInspector';
import type { OverlayBaseView, ThematicImageData, ThematicViewMode } from '../types';
import { mountLegend } from '../ui/legend';
import { mountInspectorPanel } from '../ui/inspectorPanel';
import { mountAboutPanel } from '../ui/aboutPanel';
import { mountStatusBar } from '../ui/statusBar';
import '../ui/style.css';

export const FALLBACK_NOTICE = '3D mode requires WebGL 2 - showing 2D fallback';

export interface Fallback2DOptions {
  /** Full-page container (usually #app). */
  container: HTMLElement;
  /** Texture/stats base; defaults to <BASE_URL>data/wagga-2021/. */
  dataBaseUrl?: string;
  year?: number;
  /** Field GeoJSON URL; empty index when unavailable. */
  fieldsUrl?: string;
  /** Canvas render size cap (default 2048 px on the long edge). */
  maxCanvasSize?: number;
}

export interface Fallback2DHandle {
  root: HTMLElement;
  dispose(): void;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

/**
 * Mounts the 2D fallback viewer. Synchronous bootstrap guarantees visible
 * content on the first frame; image/data loading upgrades it in place.
 */
export function mountFallback2D(options: Fallback2DOptions): Fallback2DHandle {
  const year = options.year ?? CLASSIFICATION_YEAR;
  const dataBaseUrl =
    options.dataBaseUrl ??
    `${import.meta.env?.BASE_URL ?? '/'}data/wagga-${year}/`;
  const texturesUrl = `${dataBaseUrl}textures/`;
  const maxCanvasSize = options.maxCanvasSize ?? 2048;

  const root = document.createElement('div');
  root.className = 'wc-fallback';
  root.setAttribute('role', 'main');

  const banner = document.createElement('div');
  banner.className = 'wc-fallback__banner';
  banner.setAttribute('role', 'status');
  banner.textContent = FALLBACK_NOTICE;
  root.appendChild(banner);

  const main = document.createElement('div');
  main.className = 'wc-fallback__main';

  const canvasWrap = document.createElement('div');
  canvasWrap.className = 'wc-fallback__canvas-wrap';
  const canvas = document.createElement('canvas');
  canvas.className = 'wc-fallback__map';
  canvas.dataset.testid = 'canvas-2d';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute(
    'aria-label',
    `Sentinel-2 and crop classification map of the Wagga Wagga AOI (${year})`,
  );
  canvasWrap.appendChild(canvas);
  main.appendChild(canvasWrap);
  root.appendChild(main);
  options.container.appendChild(root);

  // Minimal in-fallback controls (base view + view mode + opacity).
  const controls = document.createElement('div');
  controls.className = 'wc-fallback__controls';
  controls.style.cssText =
    'position:absolute;top:52px;left:14px;display:flex;flex-direction:column;gap:8px;' +
    'background:rgba(11,16,22,0.78);border:1px solid rgba(255,255,255,0.12);' +
    'border-radius:12px;padding:12px;font-size:12.5px;z-index:10;min-width:190px;';
  root.appendChild(controls);

  const makeSelect = (label: string): HTMLSelectElement => {
    const wrap = document.createElement('label');
    wrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
    const span = document.createElement('span');
    span.textContent = label;
    const select = document.createElement('select');
    select.className = 'wc-btn';
    select.style.padding = '5px 8px';
    wrap.append(span, select);
    controls.appendChild(wrap);
    return select;
  };

  const baseSelect = makeSelect('Base view');
  for (const [value, label] of [
    ['rgb', 'Sentinel-2 RGB'],
    ['rgb_hillshade', 'RGB + hillshade'],
  ] as const) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    baseSelect.appendChild(opt);
  }

  const viewSelect = makeSelect('Classification');
  for (const [value, label] of [
    ['display', 'Display classes'],
    ['coarse', 'Coarse classes'],
    ['cropland', 'Cropland (binary)'],
    ['confidence', 'Confidence'],
    ['raw', 'Raw crop classes'],
  ] as const) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    viewSelect.appendChild(opt);
  }

  const opacityWrap = document.createElement('label');
  opacityWrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
  const opacityLabel = document.createElement('span');
  opacityLabel.textContent = 'Overlay opacity';
  const opacityInput = document.createElement('input');
  opacityInput.type = 'range';
  opacityInput.min = '0';
  opacityInput.max = '1';
  opacityInput.step = '0.05';
  opacityInput.value = '0.85';
  opacityInput.setAttribute('aria-label', 'Overlay opacity');
  opacityWrap.append(opacityLabel, opacityInput);
  controls.appendChild(opacityWrap);

  const aboutBtn = document.createElement('button');
  aboutBtn.type = 'button';
  aboutBtn.className = 'wc-btn';
  aboutBtn.textContent = 'About & attribution…';
  controls.appendChild(aboutBtn);

  const statusLine = document.createElement('div');
  statusLine.style.cssText = 'color:#9aa7b4;font-size:11px;';
  statusLine.textContent = 'Loading imagery…';
  controls.appendChild(statusLine);

  const legendHost = document.createElement('div');
  legendHost.style.cssText =
    'position:absolute;top:52px;right:14px;width:230px;background:rgba(11,16,22,0.78);' +
    'border:1px solid rgba(255,255,255,0.12);border-radius:12px;padding:12px;z-index:10;';
  const legendTitle = document.createElement('div');
  legendTitle.style.cssText =
    'font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#9aa7b4;margin-bottom:6px;';
  legendTitle.textContent = 'Legend';
  legendHost.appendChild(legendTitle);
  root.appendChild(legendHost);

  mountStatusBar({ thematicYear: year, profile: 'LOW_POWER', detail: '2D fallback' });

  const inspector = mountInspectorPanel(root, { initiallyHidden: true });
  const about = mountAboutPanel(root);

  const classification = new ClassificationLayer({ baseUrl: dataBaseUrl, year });
  const legend = mountLegend(legendHost, classification.getLegend());
  void classification
    .load()
    .then(() => legend.update(classification.getLegend()))
    .catch(() => undefined);

  /* --- state -------------------------------------------------------------- */
  let rgbImg: HTMLImageElement | null = null;
  let hillshadeImg: HTMLImageElement | null = null;
  let thematicData: ThematicImageData | null = null;
  let inspectorRef: DataInspector | null = null;
  let disposed = false;

  const redraw = (): void => {
    if (disposed || !rgbImg) {
      return;
    }
    const scale = Math.min(1, maxCanvasSize / Math.max(rgbImg.naturalWidth, rgbImg.naturalHeight));
    const w = Math.max(1, Math.round(rgbImg.naturalWidth * scale));
    const h = Math.max(1, Math.round(rgbImg.naturalHeight * scale));
    canvas.width = w;
    canvas.height = h;

    try {
      const composed = composeToCanvas(
        {
          rgb: rgbImg,
          hillshade: hillshadeImg,
          useHillshade: baseSelect.value === 'rgb_hillshade',
          width: w,
          height: h,
        },
        {
          view: viewSelect.value as ThematicViewMode | 'none',
          opacity: Number(opacityInput.value),
          thematic:
            thematicData ??
            ({ data: new Uint8ClampedArray(0), width: 0, height: 0 } as ThematicImageData),
          confidenceModulation: false,
        },
      );
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, w, h);
      ctx?.drawImage(composed, 0, 0);
      if (viewSelect.value === 'none' || !thematicData) {
        statusLine.textContent = thematicData ? 'Base imagery only.' : 'Imagery loaded — classification data unavailable.';
      } else {
        statusLine.textContent = 'Click the map to inspect a point.';
      }
    } catch (error) {
      // Never blank: keep the previous frame and surface the problem.
      statusLine.textContent = `Render problem: ${error instanceof Error ? error.message : String(error)}`;
    }
  };

  /* --- data loading (all failures visible, never fatal) -------------------- */
  const loadAll = async (): Promise<void> => {
    const textures = new GlobalTextureManager({ baseUrl: texturesUrl, year });
    const [rgb, hillshade, thematic, raw, fields] = await Promise.allSettled([
      loadImage(textures.url('s2_rgb_2021.webp')),
      loadImage(textures.url('s2_rgb_hillshade_2021.webp')),
      textures.decodePngToImageData(textures.url('thematic_2021.png')),
      textures.decodePngToImageData(textures.url('crop_class_raw_2021.png'), { optional: true }),
      FieldIndex.fromUrl(options.fieldsUrl ?? `${dataBaseUrl}fields/fields_simplified.geojson`),
    ]);

    if (disposed) {
      return;
    }

    if (rgb.status === 'fulfilled') {
      rgbImg = rgb.value;
    } else {
      statusLine.textContent = 'RGB imagery unavailable — classification overlay only.';
    }
    if (hillshade.status === 'fulfilled') {
      hillshadeImg = hillshade.value;
    }

    let rawImage: ThematicImageData | null = null;
    if (raw.status === 'fulfilled') {
      rawImage = raw.value;
    }
    if (thematic.status === 'fulfilled' && thematic.value) {
      thematicData = thematic.value;
      inspectorRef = new DataInspector({
        thematic: thematicData,
        raw: rawImage,
        fieldIndex: fields.status === 'fulfilled' ? fields.value : FieldIndex.empty(),
      });
    } else if (rgbImg) {
      statusLine.textContent = 'Thematic raster unavailable — base imagery only.';
    }

    redraw();
  };

  void loadAll().catch((error: unknown) => {
    statusLine.textContent = `Data loading failed: ${error instanceof Error ? error.message : String(error)}`;
  });

  /* --- interactions --------------------------------------------------------- */
  baseSelect.addEventListener('change', redraw);
  viewSelect.addEventListener('change', () => {
    classification.setView(viewSelect.value as ThematicViewMode);
    redraw();
  });
  opacityInput.addEventListener('input', () => {
    classification.setOverlayOpacity(Number(opacityInput.value));
    redraw();
  });
  aboutBtn.addEventListener('click', () => about.open());

  canvas.addEventListener('click', (event: MouseEvent) => {
    if (!thematicData || !inspectorRef) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const px = ((event.clientX - rect.left) / Math.max(rect.width, 1)) * AOI_SIZE_M;
    const py = ((event.clientY - rect.top) / Math.max(rect.height, 1)) * AOI_SIZE_M;
    const easting = AOI.west + Math.min(Math.max(px, 0), AOI_SIZE_M);
    const northing = AOI.north - Math.min(Math.max(py, 0), AOI_SIZE_M);
    const result = inspectorRef.inspect(easting, northing, { groundElevation: null });
    if (result) {
      inspector.show(result);
    }
  });

  return {
    root,
    dispose() {
      disposed = true;
      inspector.dispose();
      about.dispose();
      legend.dispose();
      root.remove();
    },
  };
}
