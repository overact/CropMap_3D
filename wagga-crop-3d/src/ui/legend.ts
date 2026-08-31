/**
 * Legend: colour swatches + labels + area (km²) / pixel counts derived from
 * stats/class_area.json via ClassificationLayer.getLegend(). Pure DOM, no
 * framework; rows are plain text so screen readers read them naturally.
 */

import type { LegendData } from '../types';

export interface LegendHandle {
  root: HTMLElement;
  update(data: LegendData): void;
  dispose(): void;
}

function formatArea(areaKm2: number | null): string {
  if (areaKm2 === null || !Number.isFinite(areaKm2)) {
    return '';
  }
  return `${areaKm2 >= 100 ? areaKm2.toFixed(0) : areaKm2.toFixed(1)} km²`;
}

function formatCount(countPx: number | null): string {
  if (countPx === null || !Number.isFinite(countPx)) {
    return '';
  }
  if (countPx >= 1_000_000) {
    return `${(countPx / 1_000_000).toFixed(1)}M px`;
  }
  if (countPx >= 1_000) {
    return `${(countPx / 1_000).toFixed(0)}k px`;
  }
  return `${countPx} px`;
}

/** Mounts a legend into `container`; call update() whenever data changes. */
export function mountLegend(container: HTMLElement, initial: LegendData): LegendHandle {
  const root = document.createElement('div');
  root.className = 'wc-legend';
  root.setAttribute('role', 'list');
  root.setAttribute('aria-label', 'Map legend');
  container.appendChild(root);

  const update = (data: LegendData): void => {
    root.replaceChildren();
    for (const entry of data.entries) {
      const row = document.createElement('div');
      row.className = 'wc-legend__row';
      row.setAttribute('role', 'listitem');

      const swatch = document.createElement('span');
      swatch.className = 'wc-legend__swatch';
      swatch.setAttribute('aria-hidden', 'true');
      swatch.style.setProperty('--swatch', entry.color);
      swatch.style.background = entry.color;

      const label = document.createElement('span');
      label.className = 'wc-legend__label';
      label.textContent = entry.label;

      const value = document.createElement('span');
      value.className = 'wc-legend__value';
      const area = formatArea(entry.areaKm2);
      const count = formatCount(entry.countPx);
      value.textContent = [area, count].filter(Boolean).join(' · ');

      row.append(swatch, label, value);
      root.appendChild(row);
    }
    if (data.note) {
      const note = document.createElement('p');
      note.className = 'wc-legend__note';
      note.textContent = data.note;
      root.appendChild(note);
    }
  };

  update(initial);

  return {
    root,
    update,
    dispose: () => {
      root.remove();
    },
  };
}
