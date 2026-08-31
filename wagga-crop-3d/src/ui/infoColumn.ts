/**
 * InfoColumn: fixed right-hand information column (dark glass, matching the
 * control panel) hosting the "hovered class" readout and the map legend.
 *
 * The legend is mounted into `legendSlot` by uiRoot (same .wc-legend module
 * as before — moved here, not duplicated). The readout tracks the most recent
 * hover: it shows that class's name + area (km²) while it is hovered and
 * returns to a hint line whenever there is no hover (pointer left / NoData).
 * The column itself captures pointer events; the canvas around it stays
 * fully interactive.
 */

export interface HoverClassInfo {
  /** Display class label (e.g. "Winter cereals"). */
  label: string;
  /** CSS colour for the class swatch (optional). */
  color?: string;
  /**
   * Area in km²: the hovered field polygon's area when the point falls inside
   * one, otherwise the class's AOI total (null when unavailable).
   */
  areaKm2: number | null;
  /** What `areaKm2` refers to; rendered as "<label>: X km²" (default "Area"). */
  areaLabel?: string;
  /** Classification confidence in [0, 1] (null when unavailable). */
  confidence: number | null;
}

export interface InfoColumnHandle {
  root: HTMLElement;
  /** Mount target for the legend module (mountLegend). */
  legendSlot: HTMLElement;
  setHoverClass(info: HoverClassInfo | null): void;
  dispose(): void;
}

const HINT_TEXT = 'Hover the terrain to inspect the class under the cursor.';

function formatArea(areaKm2: number | null): string {
  if (areaKm2 === null || !Number.isFinite(areaKm2)) {
    return '—';
  }
  // Mirrors classTooltip.formatArea: adaptive precision so hectare-scale
  // field polygons never round-display as "0.00 km²".
  if (areaKm2 >= 100) {
    return `${areaKm2.toFixed(0)} km²`;
  }
  if (areaKm2 >= 1) {
    return `${areaKm2.toFixed(1)} km²`;
  }
  if (areaKm2 >= 0.01) {
    return `${areaKm2.toFixed(2)} km²`;
  }
  return `${areaKm2.toFixed(4)} km²`;
}

function formatConfidence(confidence: number | null): string | null {
  if (confidence === null || !Number.isFinite(confidence)) {
    return null;
  }
  return `${Math.round(Math.min(1, Math.max(0, confidence)) * 100)}% confidence`;
}

function sectionTitle(text: string): HTMLElement {
  const title = document.createElement('h3');
  title.className = 'wc-info-column__title';
  title.textContent = text;
  return title;
}

/** Mounts the right info column into `container`. */
export function mountInfoColumn(container: HTMLElement): InfoColumnHandle {
  const root = document.createElement('aside');
  root.className = 'wc-info-column';
  root.setAttribute('data-testid', 'info-column');
  root.setAttribute('aria-label', 'Map information');

  const body = document.createElement('div');
  body.className = 'wc-info-column__body';
  root.appendChild(body);

  /* --- hovered-class readout --------------------------------------------- */
  body.appendChild(sectionTitle('Hovered class'));
  const hover = document.createElement('div');
  hover.className = 'wc-info-column__hover';
  hover.setAttribute('data-testid', 'hover-readout');
  hover.setAttribute('aria-live', 'polite');
  body.appendChild(hover);

  const renderHint = (): void => {
    hover.replaceChildren();
    const hint = document.createElement('p');
    hint.className = 'wc-info-column__hint';
    hint.textContent = HINT_TEXT;
    hover.appendChild(hint);
  };

  const renderClass = (info: HoverClassInfo): void => {
    hover.replaceChildren();
    const row = document.createElement('div');
    row.className = 'wc-hover-row';
    const swatch = document.createElement('span');
    swatch.className = 'wc-hover-row__swatch';
    swatch.setAttribute('aria-hidden', 'true');
    if (info.color) {
      swatch.style.setProperty('--swatch', info.color);
      swatch.style.background = info.color;
      swatch.hidden = false;
    } else {
      swatch.hidden = true;
    }
    const label = document.createElement('span');
    label.className = 'wc-hover-row__label';
    label.textContent = info.label;
    row.append(swatch, label);
    hover.appendChild(row);

    // The area token is always present and states what it refers to —
    // "Field: X km²" inside a field polygon, "Class total: X km²" otherwise
    // ('—' when the join has no value); confidence appended when available.
    const metas: string[] = [`${info.areaLabel ?? 'Area'}: ${formatArea(info.areaKm2)}`];
    const confidence = formatConfidence(info.confidence);
    if (confidence) metas.push(confidence);
    if (metas.length > 0) {
      const meta = document.createElement('p');
      meta.className = 'wc-hover-row__meta';
      meta.textContent = metas.join(' · ');
      hover.appendChild(meta);
    }
  };

  renderHint();

  /* --- legend slot --------------------------------------------------------- */
  body.appendChild(sectionTitle('Legend'));
  const legendSlot = document.createElement('div');
  legendSlot.className = 'wc-info-column__legend-slot';
  body.appendChild(legendSlot);

  container.appendChild(root);

  return {
    root,
    legendSlot,
    setHoverClass(info: HoverClassInfo | null): void {
      if (info) {
        renderClass(info);
      } else {
        renderHint();
      }
    },
    dispose: () => {
      root.remove();
    },
  };
}
