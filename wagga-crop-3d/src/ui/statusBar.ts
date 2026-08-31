/**
 * Minimal fixed bottom status bar injected into <body>.
 *
 * Shows the active thematic year, the resolved device profile and the crop
 * height exaggeration, e.g.
 * "Thematic year: 2021 · Profile: STANDARD · Crop height ×2.0".
 *
 * EXTENDED by the data/overlay/UI subsystem: the exaggeration segment plus
 * `updateStatusBar()` for live updates. The original three-option mount
 * contract (thematicYear / profile / detail) is unchanged.
 */
import type { RenderProfile } from '../types';

export interface StatusBarOptions {
  /** Active thematic year, e.g. 2021. */
  thematicYear: number;
  /** Resolved device profile, e.g. 'STANDARD'. */
  profile: string;
  /** Optional extra segment (e.g. the unmasked GPU string). */
  detail?: string;
  /** Crop height exaggeration (1..10); omitted hides the segment. */
  cropExaggeration?: number;
}

const STATUS_BAR_ID = 'wagga-status-bar';

const STATUS_STATE_KEY = Symbol('waggaStatusBarState');

interface StatusBarState {
  options: StatusBarOptions;
}

function statusBarState(el: HTMLElement): StatusBarState | undefined {
  return (el as unknown as Record<symbol, unknown>)[STATUS_STATE_KEY] as
    | StatusBarState
    | undefined;
}

function segmentsOf(options: StatusBarOptions): string[] {
  const segments = [`Thematic year: ${options.thematicYear}`, `Profile: ${options.profile}`];
  if (options.cropExaggeration !== undefined) {
    segments.push(`Crop height ×${options.cropExaggeration.toFixed(1)}`);
  }
  if (options.detail !== undefined && options.detail !== '') {
    segments.push(options.detail);
  }
  return segments;
}

function apply(el: HTMLElement, options: StatusBarOptions): void {
  el.textContent = segmentsOf(options).join('  ·  ');
  el.dataset.thematicYear = String(options.thematicYear);
  el.dataset.profile = options.profile;
  if (options.cropExaggeration !== undefined) {
    el.dataset.cropExaggeration = options.cropExaggeration.toFixed(1);
  } else {
    delete el.dataset.cropExaggeration;
  }
  (el as unknown as Record<symbol, unknown>)[STATUS_STATE_KEY] = { options } satisfies StatusBarState;
}

/**
 * Injects (or replaces) the fixed bottom status bar and returns its element.
 * Idempotent: calling twice replaces the previous bar.
 */
export function mountStatusBar(options: StatusBarOptions): HTMLDivElement {
  document.getElementById(STATUS_BAR_ID)?.remove();

  const bar = document.createElement('div');
  bar.id = STATUS_BAR_ID;
  bar.setAttribute('role', 'status');
  apply(bar, options);

  bar.style.position = 'fixed';
  bar.style.left = '0';
  bar.style.right = '0';
  bar.style.bottom = '0';
  bar.style.zIndex = '1000';
  bar.style.padding = '6px 16px';
  bar.style.fontSize = '12px';
  bar.style.lineHeight = '1.5';
  bar.style.fontFamily = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
  bar.style.textAlign = 'center';
  bar.style.letterSpacing = '0.02em';
  bar.style.color = 'rgba(255, 255, 255, 0.92)';
  bar.style.background = 'rgba(15, 23, 32, 0.82)';
  bar.style.backdropFilter = 'blur(4px)';
  bar.style.userSelect = 'none';
  bar.style.whiteSpace = 'nowrap';
  bar.style.overflow = 'hidden';
  bar.style.textOverflow = 'ellipsis';

  document.body.appendChild(bar);
  return bar;
}

/**
 * Patches the status bar in place (partial update; untouched segments stay).
 * Returns false when the element was not mounted by mountStatusBar.
 */
export function updateStatusBar(
  bar: HTMLElement,
  patch: Partial<Omit<StatusBarOptions, 'thematicYear' | 'profile'>> &
    Partial<Pick<StatusBarOptions, 'thematicYear' | 'profile'>>,
): boolean {
  const state = statusBarState(bar);
  if (!state) {
    return false;
  }
  apply(bar, { ...state.options, ...patch });
  return true;
}

/** Convenience: profile label used by callers that only have the type. */
export function profileLabel(profile: RenderProfile | string): string {
  return String(profile);
}
