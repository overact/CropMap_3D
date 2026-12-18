/**
 * RenderProfileManager: AUTO/STANDARD/LOW_POWER selection with change events
 * and a localStorage-persisted manual override.
 *
 * Resolved effects (the contract other layers read):
 *   - LOW_POWER forbids lod05 terrain (gates.lod05 = false — a boolean gate
 *     the terrain layer consults before building/steaming lod05 tiles),
 *   - DPR cap 1.0 (STANDARD: 1.5),
 *   - material variant 'overlay-shader' (the precomposed LOW_POWER material
 *     path is not implemented yet; do not claim it until it exists).
 *
 * AUTO resolves through CapabilityDetector.detectDeviceProfile(). The class
 * is Node-testable: the detector and storage are injectable, and DOM globals
 * are never touched at import time.
 */

import { detectDeviceProfile, type WebGL2Capability } from './CapabilityDetector';
import type { RenderProfile, ResolvedProfile } from '../types';

/** Material strategy selected per profile. */
export type OverlayMaterialVariant = 'overlay-shader' | 'precomposed-basic';

/** Everything a consumer needs to react to the active profile. */
export interface RenderProfileState {
  /** What the user asked for (may be AUTO). */
  requested: RenderProfile;
  /** What is actually running (never AUTO). */
  resolved: ResolvedProfile;
  /** Boolean gates: LOW_POWER forbids the lod05 terrain level. */
  gates: { lod05: boolean };
  /** devicePixelRatio cap the renderer should apply. */
  dprCap: number;
  /** Material strategy: overlay shader vs precomposed basic. */
  materialVariant: OverlayMaterialVariant;
}

/** Minimal storage surface (window.localStorage or an injected test double). */
export interface ProfileStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface RenderProfileManagerOptions {
  /** Injected detector (defaults to CapabilityDetector.detectDeviceProfile). */
  detect?: (capability?: WebGL2Capability) => ResolvedProfile;
  /** Capability probe result to pass through to AUTO detection. */
  capability?: WebGL2Capability;
  /** Storage for the manual override (defaults to window.localStorage). */
  storage?: ProfileStorage | null;
  /** localStorage key (default 'wagga-crop-3d.render-profile'). */
  storageKey?: string;
}

export const RENDER_PROFILE_STORAGE_KEY = 'wagga-crop-3d.render-profile';

const VALID_PROFILES: readonly RenderProfile[] = ['AUTO', 'STANDARD', 'LOW_POWER'];

function isRenderProfile(value: unknown): value is RenderProfile {
  return typeof value === 'string' && (VALID_PROFILES as readonly string[]).includes(value);
}

function defaultStorage(): ProfileStorage | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // localStorage can throw in privacy modes; treat as absent.
  }
  return null;
}

function stateFor(requested: RenderProfile, resolved: ResolvedProfile): RenderProfileState {
  const lowPower = resolved === 'LOW_POWER';
  return {
    requested,
    resolved,
    gates: { lod05: !lowPower },
    dprCap: lowPower ? 1.0 : 1.5,
    materialVariant: 'overlay-shader',
  };
}

export class RenderProfileManager {
  private requested: RenderProfile;
  private resolved: ResolvedProfile;

  /** Snapshot of the current (requested + resolved) profile state. */
  current(): RenderProfileState {
    return stateFor(this.requested, this.resolved);
  }
  private readonly detect: (capability?: WebGL2Capability) => ResolvedProfile;
  private readonly capability?: WebGL2Capability;
  private readonly storage: ProfileStorage | null;
  private readonly storageKey: string;
  private readonly listeners = new Set<(state: RenderProfileState) => void>();

  constructor(options: RenderProfileManagerOptions = {}) {
    this.detect = options.detect ?? detectDeviceProfile;
    this.capability = options.capability;
    this.storageKey = options.storageKey ?? RENDER_PROFILE_STORAGE_KEY;
    this.storage = options.storage === undefined ? defaultStorage() : options.storage;

    this.requested = this.loadStoredProfile();
    this.resolved = this.resolve(this.requested);
  }

  /** Currently requested profile (AUTO | STANDARD | LOW_POWER). */
  getProfile(): RenderProfile {
    return this.requested;
  }

  /** Resolved profile (STANDARD | LOW_POWER). */
  getResolvedProfile(): ResolvedProfile {
    return this.resolved;
  }

  /** Full state snapshot: gates, DPR cap, material variant. */
  getState(): RenderProfileState {
    return stateFor(this.requested, this.resolved);
  }

  /**
   * Sets the profile. MANUAL overrides persist to storage (including an
   * explicit return to AUTO, which clears nothing — 'AUTO' is stored like any
   * other choice). Emits 'change' only when the resolved behaviour changed.
   */
  setProfile(profile: RenderProfile): void {
    if (!isRenderProfile(profile)) {
      throw new Error(`RenderProfileManager: unknown profile "${String(profile)}"`);
    }
    const nextResolved = this.resolve(profile);
    const behaviourChanged =
      nextResolved !== this.resolved || this.requested !== profile;
    this.requested = profile;
    this.resolved = nextResolved;
    this.store(profile);
    if (behaviourChanged) {
      this.emit();
    }
  }

  /**
   * Re-runs AUTO detection (e.g. after the GL context changes). Manual
   * overrides are respected: call setProfile('AUTO') first to return to auto.
   */
  reevaluate(): void {
    const nextResolved = this.resolve(this.requested);
    if (nextResolved !== this.resolved) {
      this.resolved = nextResolved;
      this.emit();
    }
  }

  /** Subscribes to change events; returns an unsubscribe function. */
  onChange(listener: (state: RenderProfileState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.listeners.clear();
  }

  /* ---------------------------------------------------------------------- */

  private resolve(profile: RenderProfile): ResolvedProfile {
    if (profile === 'AUTO') {
      try {
        return this.detect(this.capability);
      } catch {
        // Detection itself failed (e.g. no DOM in Node tests / SSR): fall
        // back to the conservative LOW_POWER profile.
        return 'LOW_POWER';
      }
    }
    return profile;
  }

  private loadStoredProfile(): RenderProfile {
    try {
      const stored = this.storage?.getItem(this.storageKey) ?? null;
      if (stored !== null && isRenderProfile(stored)) {
        return stored;
      }
    } catch {
      // Storage access failure falls back to AUTO.
    }
    return 'AUTO';
  }

  private store(profile: RenderProfile): void {
    try {
      this.storage?.setItem(this.storageKey, profile);
    } catch {
      // Persistence is best-effort (quota / privacy modes).
    }
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) {
      listener(state);
    }
  }
}
