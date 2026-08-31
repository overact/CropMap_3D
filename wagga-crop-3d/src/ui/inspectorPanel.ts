/**
 * Inspector panel: renders a CoordQueryResult (all fields) plus the two
 * mandatory disclaimer strings. Updates are announced politely via aria-live.
 */

import type { CoordQueryResultFull } from '../types';
import { ORIGIN_N } from '../layers/aoi';

export interface InspectorPanelHandle {
  root: HTMLElement;
  show(result: CoordQueryResultFull): void;
  clear(): void;
  dispose(): void;
}

const NAN_LABEL = '—';

function num(value: number | null | undefined, digits = 2, unit = ''): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return NAN_LABEL;
  }
  return `${value.toFixed(digits)}${unit}`;
}

function int(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return NAN_LABEL;
  }
  return String(Math.round(value));
}

function lonLat(lon: number, lat: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(5)}°${ns} ${Math.abs(lon).toFixed(5)}°${ew}`;
}

export interface InspectorPanelOptions {
  /** Start collapsed/hidden until the first query (default true). */
  initiallyHidden?: boolean;
}

/** Mounts the inspector panel into `container` (usually the UI root). */
export function mountInspectorPanel(
  container: HTMLElement,
  options: InspectorPanelOptions = {},
): InspectorPanelHandle {
  const root = document.createElement('aside');
  root.className = 'wc-inspector';
  root.setAttribute('aria-label', 'Point inspector');
  if (options.initiallyHidden !== false) {
    root.hidden = true;
  }

  const header = document.createElement('div');
  header.className = 'wc-inspector__header';
  const title = document.createElement('h2');
  title.className = 'wc-inspector__title';
  title.textContent = 'Point inspector';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'wc-btn wc-btn--icon';
  close.setAttribute('aria-label', 'Close inspector');
  close.textContent = '×';
  close.addEventListener('click', () => {
    root.hidden = true;
  });
  header.append(title, close);

  const body = document.createElement('div');
  body.className = 'wc-inspector__body';
  body.setAttribute('role', 'region');
  body.setAttribute('aria-live', 'polite');

  const table = document.createElement('table');
  table.className = 'wc-kv';
  const tbody = document.createElement('tbody');
  table.appendChild(tbody);

  const setRow = (key: string, value: string): void => {
    let row = tbody.querySelector<HTMLTableRowElement>(`tr[data-key="${key}"]`);
    if (!row) {
      row = document.createElement('tr');
      row.dataset.key = key;
      const th = document.createElement('th');
      th.scope = 'row';
      th.textContent = key;
      const td = document.createElement('td');
      row.append(th, td);
      tbody.appendChild(row);
    }
    const td = row.lastElementChild;
    if (td) {
      td.textContent = value;
    }
  };

  body.appendChild(table);

  const disclaimers = document.createElement('div');
  const addDisclaimer = (text: string): HTMLElement => {
    const p = document.createElement('p');
    p.className = 'wc-disclaimer';
    p.textContent = text;
    disclaimers.appendChild(p);
    return p;
  };
  const heightDisclaimer = addDisclaimer('');
  const boundaryDisclaimer = addDisclaimer('');
  body.appendChild(disclaimers);

  root.append(header, body);
  container.appendChild(root);

  const show = (r: CoordQueryResultFull): void => {
    root.hidden = false;
    setRow('Longitude / latitude', lonLat(r.lon, r.lat));
    setRow('Easting / northing', `${int(r.easting)} / ${int(r.northing)} m (MGA55)`);
    setRow('Scene local x / z', `${num(r.local.x, 1)} / ${num(-(r.northing - ORIGIN_N), 1)} m`);
    setRow('Ground elevation', `${num(r.groundElevation, 1, ' m AHD')}`);
    setRow('Display crop class', r.displayCropClass ?? `NoData (${r.cropClassId ?? '—'})`);
    setRow('Raw crop class', r.rawCropClass !== null ? String(r.rawCropClass) : NAN_LABEL);
    setRow(
      'WorldCover 2021',
      r.worldCoverClass !== null
        ? `${r.worldCoverClass}${r.worldCoverLabel ? ` — ${r.worldCoverLabel}` : ''}`
        : NAN_LABEL,
    );
    setRow('Field / patch', r.fieldClass ?? 'no field data');
    setRow('Confidence', r.confidence !== null ? `${Math.round(r.confidence * 100)}` : NAN_LABEL);
    setRow(
      'Temporary-crop flag (A bit0)',
      r.temporaryCropFlag === null ? NAN_LABEL : r.temporaryCropFlag ? 'set' : 'unset',
    );
    setRow('Classification year', String(r.classificationYear));
    setRow('Height preset', r.heightPresetKey ?? 'NONE');
    setRow('Preset height', num(r.physicalHeightM, 2, ' m'));
    setRow(`Visual height (×${r.visualHeightScale.toFixed(1)})`, num(r.visualHeightM, 2, ' m'));
    setRow('Classification source', r.classificationSource ?? NAN_LABEL);
    setRow('Field', r.fieldName ?? NAN_LABEL);

    heightDisclaimer.textContent = r.heightSourceLabel;
    boundaryDisclaimer.textContent = r.boundarySourceLabel;
  };

  const clear = (): void => {
    root.hidden = true;
  };

  return {
    root,
    show,
    clear,
    dispose: () => {
      root.remove();
    },
  };
}
