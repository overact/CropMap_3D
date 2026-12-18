import { describe, expect, it } from 'vitest';
import { detectDeviceProfile, type WebGL2Capability } from './CapabilityDetector';

function capability(overrides: Partial<WebGL2Capability>): WebGL2Capability {
  return {
    webgl2: true,
    maxTextureSize: 16384,
    renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)',
    ...overrides,
  };
}

describe('detectDeviceProfile', () => {
  it('classifies a capable desktop GPU as STANDARD', () => {
    expect(detectDeviceProfile(capability({}))).toBe('STANDARD');
  });

  it('classifies software rasterisers as LOW_POWER', () => {
    expect(detectDeviceProfile(capability({ renderer: 'SwiftShader (Software)' }))).toBe(
      'LOW_POWER',
    );
  });

  it('classifies known mobile GPUs as LOW_POWER', () => {
    expect(detectDeviceProfile(capability({ renderer: 'ANGLE (Adreno (TM) 740)' }))).toBe(
      'LOW_POWER',
    );
  });

  it('classifies missing WebGL 2 as LOW_POWER', () => {
    expect(
      detectDeviceProfile(capability({ webgl2: false, maxTextureSize: 0, renderer: 'unavailable' })),
    ).toBe('LOW_POWER');
  });

  it('classifies very small GL limits as LOW_POWER', () => {
    expect(detectDeviceProfile(capability({ maxTextureSize: 2048 }))).toBe('LOW_POWER');
  });

  it('classifies common desktop integrated GPUs as LOW_POWER', () => {
    expect(
      detectDeviceProfile(capability({ renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 620)' })),
    ).toBe('LOW_POWER');
    expect(
      detectDeviceProfile(capability({ renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics)' })),
    ).toBe('LOW_POWER');
    expect(
      detectDeviceProfile(capability({ renderer: 'ANGLE (AMD, AMD Radeon(TM) Graphics)' })),
    ).toBe('LOW_POWER');
  });
});
