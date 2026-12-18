/**
 * Runtime capability detection for the 3D viewer.
 *
 * Runs before any visible renderer is created so the app can pick a render
 * profile without touching the DOM canvas the viewer will later own.
 */
import type { ResolvedProfile } from '../types';

export interface WebGL2Capability {
  /** Whether a WebGL 2 context could be created. */
  webgl2: boolean;
  /** GL_MAX_TEXTURE_SIZE of the probe context; 0 when unavailable. */
  maxTextureSize: number;
  /** Unmasked GPU/renderer string, or a short fallback description. */
  renderer: string;
}

/** Canvas flavours that can host a WebGL 2 probe context. */
export type WebGLProbeCanvas = HTMLCanvasElement | OffscreenCanvas;

const SOFTWARE_RENDERER_PATTERNS: readonly RegExp[] = [
  /swiftshader/i,
  /llvmpipe/i,
  /softpipe/i,
  /software\s+(?:webgl|renderer)/i,
];

const MOBILE_GPU_PATTERNS: readonly RegExp[] = [
  /adreno/i,
  /mali/i,
  /powervr/i,
  /videocore/i,
  /vivante/i,
];

/** Common desktop integrated GPUs that should not force high-performance. */
const INTEGRATED_GPU_PATTERNS: readonly RegExp[] = [
  /intel.*(?:hd|uhd|iris).*graphics/i,
  /radeon(?:\(tm\))?\s+graphics/i,
];

/**
 * Probe for a WebGL 2 context on an offscreen (not-in-DOM) canvas.
 *
 * Never throws: failures are reported as `webgl2: false`. The probe context
 * is released via WEBGL_lose_context when the extension is available.
 */
export function detectWebGL2(canvas?: WebGLProbeCanvas): WebGL2Capability {
  const probe = canvas ?? document.createElement('canvas');
  try {
    // HTMLCanvasElement and OffscreenCanvas expose the same GL context API;
    // the cast keeps the call site stable across DOM lib revisions.
    const gl = (probe as HTMLCanvasElement).getContext('webgl2');
    if (!gl) {
      return { webgl2: false, maxTextureSize: 0, renderer: 'unavailable' };
    }

    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = debugInfo
      ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));

    const maxTextureSizeRaw: unknown = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    const maxTextureSize = typeof maxTextureSizeRaw === 'number' ? maxTextureSizeRaw : 0;

    gl.getExtension('WEBGL_lose_context')?.loseContext();

    return { webgl2: true, maxTextureSize, renderer };
  } catch {
    return { webgl2: false, maxTextureSize: 0, renderer: 'error' };
  }
}

/**
 * Heuristic device profile from the capability probe.
 *
 * LOW_POWER when any of the following hold:
 * - WebGL 2 is unavailable,
 * - the GPU string looks like a software rasteriser (SwiftShader, llvmpipe…),
 * - the GPU string matches a known mobile/integrated part,
 * - the reported GL limits are very small, or
 * - few CPU cores coincide with a high-DPI display.
 *
 * When `capability` is omitted a fresh probe context is created. In
 * non-browser environments (e.g. unit tests on Node) DOM globals are absent
 * and the DPI/core heuristics degrade to neutral values, so results are
 * driven purely by the probe passed in.
 */
export function detectDeviceProfile(capability?: WebGL2Capability): ResolvedProfile {
  const caps = capability ?? detectWebGL2();
  const renderer = caps.renderer;

  const isSoftwareRenderer = SOFTWARE_RENDERER_PATTERNS.some((pattern) => pattern.test(renderer));
  const isMobileGpu = MOBILE_GPU_PATTERNS.some((pattern) => pattern.test(renderer));
  const isIntegratedGpu = INTEGRATED_GPU_PATTERNS.some((pattern) => pattern.test(renderer));

  const devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
  const hardwareConcurrency =
    typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
      ? navigator.hardwareConcurrency
      : 4;

  const lowPower =
    !caps.webgl2 ||
    (caps.maxTextureSize > 0 && caps.maxTextureSize < 4096) ||
    isSoftwareRenderer ||
    isMobileGpu ||
    isIntegratedGpu ||
    (hardwareConcurrency <= 4 && devicePixelRatio > 2);

  return lowPower ? 'LOW_POWER' : 'STANDARD';
}
