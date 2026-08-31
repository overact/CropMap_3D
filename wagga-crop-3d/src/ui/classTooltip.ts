/**
 * ClassTooltip: floating hover card that follows the cursor over the 3D
 * terrain and shows the display class under the pointer — class name, the
 * hovered field polygon's area (km²) when the point falls inside one
 * (labelled "Field:"), otherwise the class's AOI total ("Class total:"),
 * plus the classification confidence when available.
 *
 * Pure DOM; `pointer-events: none` (see style.css) so the card never
 * interferes with canvas interaction or the click inspector. Positioned in
 * the fixed .wc-ui-root overlay, offset (12, 12) from the cursor and clamped
 * to the viewport.
 */

export interface ClassTooltipData {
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

export interface ClassTooltipHandle {
  root: HTMLElement;
  /** Shows the card at the given viewport (client) coordinates. */
  show(data: ClassTooltipData, clientX: number, clientY: number): void;
  hide(): void;
  dispose(): void;
}

const CURSOR_OFFSET_PX = 12;
const VIEWPORT_MARGIN_PX = 8;

function formatArea(areaKm2: number | null): string {
  if (areaKm2 === null || !Number.isFinite(areaKm2)) {
    return '—';
  }
  // Adaptive precision: class totals are tens–hundreds of km², but single
  // field polygons can be a few hectares (0.00X km²) — never round-display
  // those as "0.0 km²".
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

function formatConfidence(confidence: number | null): string {
  if (confidence === null || !Number.isFinite(confidence)) {
    return '—';
  }
  return `${Math.round(Math.min(1, Math.max(0, confidence)) * 100)}%`;
}

/** Mounts the hover tooltip into `container` (hidden until show()). */
export function mountClassTooltip(container: HTMLElement): ClassTooltipHandle {
  const root = document.createElement('div');
  root.className = 'wc-class-tooltip';
  root.setAttribute('data-testid', 'class-tooltip');
  root.setAttribute('role', 'tooltip');
  root.hidden = true;
  container.appendChild(root);

  const nameRow = document.createElement('div');
  nameRow.className = 'wc-class-tooltip__name';
  const swatch = document.createElement('span');
  swatch.className = 'wc-class-tooltip__swatch';
  swatch.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'wc-class-tooltip__label';
  nameRow.append(swatch, label);

  const areaRow = document.createElement('div');
  areaRow.className = 'wc-class-tooltip__meta';
  const confidenceRow = document.createElement('div');
  confidenceRow.className = 'wc-class-tooltip__meta';
  root.append(nameRow, areaRow, confidenceRow);

  const show = (data: ClassTooltipData, clientX: number, clientY: number): void => {
    label.textContent = data.label;
    if (data.color) {
      swatch.style.setProperty('--swatch', data.color);
      swatch.style.background = data.color;
      swatch.hidden = false;
    } else {
      swatch.hidden = true;
    }
    areaRow.textContent = `${data.areaLabel ?? 'Area'}: ${formatArea(data.areaKm2)}`;
    confidenceRow.textContent = `Confidence: ${formatConfidence(data.confidence)}`;

    root.hidden = false;
    // Clamp inside the viewport (flip to the other side of the cursor near
    // the right/bottom edges) so the card never leaves the screen.
    const rect = root.getBoundingClientRect();
    let x = clientX + CURSOR_OFFSET_PX;
    let y = clientY + CURSOR_OFFSET_PX;
    if (x + rect.width + VIEWPORT_MARGIN_PX > window.innerWidth) {
      x = clientX - rect.width - CURSOR_OFFSET_PX;
    }
    if (y + rect.height + VIEWPORT_MARGIN_PX > window.innerHeight) {
      y = clientY - rect.height - CURSOR_OFFSET_PX;
    }
    x = Math.max(VIEWPORT_MARGIN_PX, x);
    y = Math.max(VIEWPORT_MARGIN_PX, y);
    root.style.left = `${Math.round(x)}px`;
    root.style.top = `${Math.round(y)}px`;
  };

  return {
    root,
    show,
    hide: () => {
      root.hidden = true;
    },
    dispose: () => {
      root.remove();
    },
  };
}
