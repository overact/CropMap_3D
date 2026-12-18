/**
 * RenderProfileManager: AUTO resolution, LOW_POWER gating (lod05 + DPR),
 * material variant, change events and localStorage persistence.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  RenderProfileManager,
  type ProfileStorage,
} from '../../src/capabilities/RenderProfileManager';
import type { ResolvedProfile } from '../../src/types';

function fakeStorage(initial: Record<string, string> = {}): ProfileStorage & { store: Record<string, string> } {
  const store: Record<string, string> = { ...initial };
  return {
    store,
    getItem: (key) => store[key] ?? null,
    setItem: (key, value) => {
      store[key] = value;
    },
    removeItem: (key) => {
      delete store[key];
    },
  };
}

describe('RenderProfileManager — explicit profiles', () => {
  it('STANDARD: lod05 allowed, DPR cap 1.5, overlay shader variant', () => {
    const manager = new RenderProfileManager({ storage: fakeStorage(), detect: () => 'LOW_POWER' });
    manager.setProfile('STANDARD');
    const state = manager.getState();
    expect(state.requested).toBe('STANDARD');
    expect(state.resolved).toBe('STANDARD');
    expect(state.gates.lod05).toBe(true);
    expect(state.dprCap).toBe(1.5);
    expect(state.materialVariant).toBe('overlay-shader');
  });

  it('LOW_POWER: forbids lod05, DPR cap 1.0, keeps the overlay shader variant', () => {
    const manager = new RenderProfileManager({ storage: fakeStorage(), detect: () => 'STANDARD' });
    manager.setProfile('LOW_POWER');
    const state = manager.getState();
    expect(state.resolved).toBe('LOW_POWER');
    expect(state.gates.lod05).toBe(false);
    expect(state.dprCap).toBe(1.0);
    // The precomposed material path is not implemented yet; the profile
    // must not claim a variant the app does not actually use.
    expect(state.materialVariant).toBe('overlay-shader');
  });

  it('rejects unknown profiles with a readable error', () => {
    const manager = new RenderProfileManager({ storage: fakeStorage() });
    expect(() => manager.setProfile('TURBO' as never)).toThrowError(/unknown profile/i);
  });
});

describe('RenderProfileManager — AUTO', () => {
  it('resolves through the injected detector', () => {
    const detect = vi.fn(() => 'LOW_POWER' as ResolvedProfile);
    const manager = new RenderProfileManager({ storage: fakeStorage(), detect });
    expect(manager.getProfile()).toBe('AUTO');
    expect(manager.getResolvedProfile()).toBe('LOW_POWER');
    expect(detect).toHaveBeenCalled();
    expect(manager.getState().gates.lod05).toBe(false);
  });

  it('reevaluate() re-runs detection and emits when behaviour changes', () => {
    let resolved: ResolvedProfile = 'STANDARD';
    const manager = new RenderProfileManager({
      storage: fakeStorage(),
      detect: () => resolved,
    });
    const changes: Array<ReturnType<RenderProfileManager['getState']>> = [];
    manager.onChange((state) => changes.push(state));
    resolved = 'LOW_POWER';
    manager.reevaluate();
    expect(manager.getResolvedProfile()).toBe('LOW_POWER');
    expect(changes).toHaveLength(1);
    resolved = 'STANDARD';
    manager.reevaluate();
    expect(changes).toHaveLength(2);
  });
});

describe('RenderProfileManager — persistence + events', () => {
  it('persists manual overrides to the injected storage', () => {
    const storage = fakeStorage();
    const manager = new RenderProfileManager({ storage });
    manager.setProfile('LOW_POWER');
    expect(storage.store['wagga-crop-3d.render-profile']).toBe('LOW_POWER');
    // A new manager restores the override.
    const second = new RenderProfileManager({ storage });
    expect(second.getProfile()).toBe('LOW_POWER');
    expect(second.getState().gates.lod05).toBe(false);
  });

  it('ignores corrupted stored values and falls back to AUTO', () => {
    const storage = fakeStorage({ 'wagga-crop-3d.render-profile': 'ULTRA' });
    const manager = new RenderProfileManager({ storage });
    expect(manager.getProfile()).toBe('AUTO');
  });

  it('emits change events only when behaviour changes', () => {
    const manager = new RenderProfileManager({ storage: fakeStorage() });
    const changes: string[] = [];
    manager.onChange((state) => changes.push(`${state.requested}/${state.resolved}`));
    manager.setProfile('STANDARD');
    manager.setProfile('STANDARD'); // no change
    manager.setProfile('LOW_POWER');
    manager.setProfile('STANDARD');
    expect(changes).toEqual(['STANDARD/STANDARD', 'LOW_POWER/LOW_POWER', 'STANDARD/STANDARD']);
  });

  it('unsubscribe stops event delivery', () => {
    const manager = new RenderProfileManager({ storage: fakeStorage() });
    let calls = 0;
    const unsub = manager.onChange(() => {
      calls += 1;
    });
    manager.setProfile('LOW_POWER');
    unsub();
    manager.setProfile('STANDARD');
    expect(calls).toBe(1);
  });
});
