/**
 * Global texture loading + the shared classification overlay render paths.
 *
 * - Loads the three global textures for the thematic year with the correct
 *   colour spaces: s2_rgb_2021.webp + s2_rgb_hillshade_2021.webp as sRGB,
 *   thematic_2021.png as raw data (NoColorSpace, NEAREST, no mipmaps).
 * - Decodes thematic_2021.png once into a CPU-side Uint8ClampedArray so
 *   picking / the inspector can sample data without GPU readback.
 * - makeClassificationOverlayMaterial(): the ready-to-use shader material the
 *   terrain layer applies to its meshes (base RGB or RGB+hillshade, overlay
 *   mixed by class colour LUT + opacity + optional confidence modulation).
 * - composeToCanvas(): the same composition done with a 2D canvas (no
 *   shaders) so the WebGL-less fallback and the LOW_POWER profile share it.
 */

import * as THREE from 'three';
import type { OverlayBaseView, ThematicImageData, ThematicViewMode } from '../types';
import { CLASSIFICATION_YEAR, GRID_SIZE_PX } from './aoi';
import { decodePngBytes, isPng } from './pngDecode';
import {
  buildClassLutRgba,
  classIdToCssColor,
  decodeThematicRgba,
  hasTemporaryCropFlag,
  isCropClass,
} from './thematicDecode';

/** Default base URL of the texture directory (Vite base-relative). */
export function defaultTexturesBaseUrl(year: number = CLASSIFICATION_YEAR): string {
  const base = import.meta.env?.BASE_URL ?? '/';
  return `${base}data/wagga-${year}/textures/`;
}

/** All textures owned by the global manager. */
export interface GlobalTextures {
  rgb: THREE.Texture;
  hillshade: THREE.Texture;
  thematic: THREE.Texture;
  /** crop_class_raw_2021.png (grayscale ids); null when unavailable. */
  raw: THREE.Texture | null;
}

/**
 * Decoded CPU copy of a raster plus the ImageBitmap/canvas it came from, so
 * the 2D compositor can reuse it without a second decode.
 */
export interface DecodedImageData extends ThematicImageData {
  source: CanvasImageSource;
}

export interface GlobalTextureManagerOptions {
  /** Base URL ending in '/'; defaults to <BASE_URL>data/wagga-<year>/textures/. */
  baseUrl?: string;
  year?: number;
  /** Anisotropy for the sRGB base textures (from renderer capabilities). */
  anisotropy?: number;
}

/**
 * Loads the global textures lazily. Each exposure is a promise; failures
 * reject the promise (callers decide how loud to be). The thematic CPU decode
 * shares the fetched blob with the GPU texture upload path.
 */
export class GlobalTextureManager {
  readonly rgb: Promise<THREE.Texture>;
  readonly hillshade: Promise<THREE.Texture>;
  readonly thematic: Promise<THREE.Texture>;
  /** Resolves null when crop_class_raw_2021.png cannot be loaded. */
  readonly raw: Promise<THREE.Texture | null>;

  /** Decoded RGBA8 copy of thematic_2021.png (2500x2500, one px = 10 m). */
  readonly thematicImageData: Promise<ThematicImageData>;
  /** Decoded copy of crop_class_raw_2021.png; null when unavailable. */
  readonly rawImageData: Promise<ThematicImageData | null>;

  private readonly baseUrl: string;
  private readonly anisotropy: number;
  private readonly loader: THREE.TextureLoader;
  private disposed = false;

  constructor(options: GlobalTextureManagerOptions = {}) {
    const year = options.year ?? CLASSIFICATION_YEAR;
    this.baseUrl = options.baseUrl ?? defaultTexturesBaseUrl(year);
    this.anisotropy = options.anisotropy ?? 1;
    this.loader = new THREE.TextureLoader();
    this.loader.setCrossOrigin('anonymous');

    this.rgb = this.loadColorTexture(this.url('s2_rgb_2021.webp'));
    this.hillshade = this.loadColorTexture(this.url('s2_rgb_hillshade_2021.webp'));
    this.thematic = this.loadDataTexture(this.url('thematic_2021.png'), {
      mipmaps: false,
    }).then((texture) => {
      if (!texture) {
        throw new Error(`thematic_2021.png could not be loaded`);
      }
      return texture;
    });
    // Raw crop classes are optional: a missing file resolves to null.
    this.raw = this.loadDataTexture(this.url('crop_class_raw_2021.png'), {
      mipmaps: false,
      optional: true,
    });

    this.thematicImageData = this.decodePngToImageData(this.url('thematic_2021.png')).then(
      (img) => img as ThematicImageData,
    );
    this.rawImageData = this.decodePngToImageData(this.url('crop_class_raw_2021.png'), {
      optional: true,
    }).then((img) => img as ThematicImageData | null);
  }

  /** Convenience: await every texture at once. */
  async loadAll(): Promise<GlobalTextures> {
    const [rgb, hillshade, thematic, raw] = await Promise.all([
      this.rgb,
      this.hillshade,
      this.thematic,
      this.raw,
    ]);
    return { rgb, hillshade, thematic, raw };
  }

  url(file: string): string {
    return this.baseUrl + file;
  }

  /** Disposes every texture once its promise settled (best effort). */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    const disposeTexture = (texture: THREE.Texture | null | undefined): void => {
      texture?.dispose();
    };
    this.rgb.then(disposeTexture, () => undefined);
    this.hillshade.then(disposeTexture, () => undefined);
    this.thematic.then(disposeTexture, () => undefined);
    this.raw.then(disposeTexture, () => undefined);
  }

  private loadColorTexture(url: string): Promise<THREE.Texture> {
    return this.loader.loadAsync(url).then((texture) => {
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.magFilter = THREE.LinearFilter;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.generateMipmaps = true;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.anisotropy = this.anisotropy;
      return texture;
    });
  }

  private loadDataTexture(
    url: string,
    opts: { mipmaps: boolean; optional?: boolean },
  ): Promise<THREE.Texture | null> {
    return this.loader.loadAsync(url).then(
      (texture) => {
        // Raw data: no colour-space conversion, NEAREST sampling, no mips.
        texture.colorSpace = THREE.NoColorSpace;
        texture.magFilter = THREE.NearestFilter;
        texture.minFilter = opts.mipmaps ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
        texture.generateMipmaps = opts.mipmaps;
        texture.wrapS = THREE.ClampToEdgeWrapping;
        texture.wrapT = THREE.ClampToEdgeWrapping;
        return texture;
      },
      (error) => {
        if (opts.optional) {
          return null;
        }
        throw error;
      },
    );
  }

  /**
   * Decodes a PNG URL into RGBA8 pixels losslessly. PNG bytes go through the
   * dedicated pngDecode module — a canvas round-trip would premultiply and
   * destroy the RGB of every A=0 texel (the thematic alpha byte is a FLAGS
   * channel; see pngDecode.ts). Non-PNG payloads (none today) fall back to
   * the legacy canvas path. Never touches WebGL.
   */
  async decodePngToImageData(
    url: string,
    opts: { optional?: boolean } = {},
  ): Promise<ThematicImageData | null> {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        if (opts.optional) {
          return null;
        }
        throw new Error(`HTTP ${response.status} for ${url}`);
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (isPng(bytes)) {
        const png = await decodePngBytes(bytes);
        return { data: png.data, width: png.width, height: png.height };
      }
      return decodeViaCanvas(bytes, url);
    } catch (error) {
      if (opts.optional) {
        return null;
      }
      throw error;
    }
  }

  /**
   * Fetches a raster URL once and returns both a THREE.Texture (colour space
   * + filtering per the data contract) and its decoded pixels. Used where the
   * same image must feed the GPU path and the 2D compositor.
   */
  async loadWithDataTexture(
    url: string,
    opts: { srgb: boolean; mipmaps: boolean; optional?: boolean },
  ): Promise<{ texture: THREE.Texture | null; image: ThematicImageData | null }> {
    try {
      const response = await fetch(url);
      if (!response.ok) {
        if (opts.optional) {
          return { texture: null, image: null };
        }
        throw new Error(`HTTP ${response.status} for ${url}`);
      }
      const blob = await response.blob();
      const image = await decodeBlobToImageData(blob);
      const texture = new THREE.Texture(image.source as CanvasImageSource);
      texture.colorSpace = opts.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      texture.magFilter = THREE.NearestFilter;
      texture.minFilter = THREE.NearestFilter;
      texture.generateMipmaps = false;
      texture.wrapS = THREE.ClampToEdgeWrapping;
      texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.needsUpdate = true;
      return { texture, image };
    } catch (error) {
      if (opts.optional) {
        return { texture: null, image: null };
      }
      throw error;
    }
  }
}

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'sync';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to decode image ${url}`));
    img.src = url;
  });
}

/**
 * Legacy canvas decode for NON-PNG payloads (fallback path — every class
 * raster shipped by data-prep is a PNG and takes the lossless route above).
 * WARNING: canvas storage is premultiplied, so A=0 texels lose their RGB —
 * never use this for the thematic class rasters.
 */
async function decodeViaCanvas(bytes: Uint8Array, url: string): Promise<ThematicImageData> {
  const objectUrl = URL.createObjectURL(
    new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' }),
  );
  try {
    const img = await loadImageElement(objectUrl);
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('2D canvas context unavailable for image decode');
    }
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    return { data, width: canvas.width, height: canvas.height } satisfies ThematicImageData;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function decodeBlobToImageData(blob: Blob): Promise<DecodedImageData> {
  let width = 0;
  let height = 0;
  let source: CanvasImageSource;
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    width = bitmap.width;
    height = bitmap.height;
    source = bitmap;
  } else {
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImageElement(objectUrl);
      width = img.naturalWidth;
      height = img.naturalHeight;
      source = img;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('2D canvas context unavailable for image decode');
  }
  ctx.drawImage(source, 0, 0);
  const data = ctx.getImageData(0, 0, width, height).data;
  return { data, width, height, source };
}

/* ------------------------------------------------------------------------ */
/* Class colour LUT texture                                                  */
/* ------------------------------------------------------------------------ */

/**
 * 256x1 RGBA DataTexture for the display class ids. NEAREST + no mipmaps +
 * NoColorSpace so the shader reads exact byte values.
 */
export function createThematicLutTexture(): THREE.DataTexture {
  const lut = buildClassLutRgba();
  const texture = new THREE.DataTexture(lut, 256, 1, THREE.RGBAFormat);
  texture.colorSpace = THREE.NoColorSpace;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.needsUpdate = true;
  return texture;
}

/* ------------------------------------------------------------------------ */
/* Overlay shader material                                                   */
/* ------------------------------------------------------------------------ */

export interface OverlayMaterialOptions {
  baseView?: OverlayBaseView;
  /** Overlay strength 0..1 (default 0.85). */
  overlayOpacity?: number;
  /** Scale overlay alpha by WorldCereal confidence (default false). */
  confidenceModulation?: boolean;
  /** Initial thematic view mode (default 'display'). */
  view?: ThematicViewMode;
  /** Custom LUT texture; a fresh 256x1 LUT is created when omitted. */
  lutTex?: THREE.Texture;
  /** crop_class_raw_2021 texture for the 'raw' view; 1x1 fallback if absent. */
  rawTex?: THREE.Texture | null;
}

const FRAG_VIEW_LUT = 0;
const FRAG_VIEW_CROPLAND = 1;
const FRAG_VIEW_CONFIDENCE = 2;

/** Safe uniform accessor (uniforms are index-typed under noUncheckedIndexedAccess). */
function setUniform(
  material: THREE.ShaderMaterial,
  name: string,
  value: number | boolean | THREE.Texture | THREE.Color,
): void {
  const uniform = material.uniforms[name];
  if (uniform) {
    uniform.value = value;
  }
}

/** Shader fragment for the view modes (see setOverlayViewMode). */
function viewToShaderMode(mode: ThematicViewMode): number {
  switch (mode) {
    case 'cropland':
      return FRAG_VIEW_CROPLAND;
    case 'confidence':
      return FRAG_VIEW_CONFIDENCE;
    default:
      return FRAG_VIEW_LUT;
  }
}

const VERTEX_SHADER = /* glsl */ `
// <common> provides isPerspectiveMatrix(), required by <logdepthbuf_vertex>.
#include <common>
varying vec2 vUv;

#include <fog_pars_vertex>
// Logarithmic depth: the renderer runs with logarithmicDepthBuffer: true, so
// every material on the scene must evaluate these chunks. Without them this
// surface wrote plain linear gl_Position.z while all built-in materials
// (field lines, crop instances, highlight outlines) wrote logarithmic
// gl_FragDepth — the mixed depth conventions made the terrain surface and
// everything standing on it fight over the depth buffer, which showed up as
// pixels flickering while the camera rotates.
#include <logdepthbuf_pars_vertex>

void main() {
  vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;

  #include <logdepthbuf_vertex>
  #include <fog_vertex>
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D uRgb;
uniform sampler2D uHillshade;
uniform float uUseHillshade;
uniform sampler2D uThematic;
uniform sampler2D uRawClass;
uniform float uUseRawClass;
uniform sampler2D uLut;
uniform float uOverlayEnabled;
uniform float uOverlayOpacity;
uniform float uConfidenceModulation;
uniform float uDimUnflagged;
uniform float uView;
uniform vec3 uCropColor;
uniform vec3 uNonCropColor;

varying vec2 vUv;

// Neon display curve (task 7): makes classification masks read as masks on
// top of the RGB imagery instead of blending into it. gamma 0.85 lifts the
// lower range, then chroma is stretched 1.3x around the Rec.709 luma. The
// curve is monotonic and applied identically to every class — the measured
// visible-palette separation actually IMPROVES (min pairwise RGB distance
// 49.4 vs 42.5 raw; Built-up vs Other temporary crops 73 vs 70.5), see the
// neon test in tests/overlay/hoverClasses.test.ts which mirrors these exact
// constants. Display-only: the LUT bytes / CLASS_TABLE base colours and the
// stats values are untouched.
vec3 neonColor(vec3 c) {
  vec3 lifted = pow(clamp(c, 0.0, 1.0), vec3(0.85));
  float luma = dot(lifted, vec3(0.2126, 0.7152, 0.0722));
  return clamp(mix(vec3(luma), lifted, 1.3), 0.0, 1.0);
}

#include <fog_pars_fragment>
// Pairs with <logdepthbuf_pars_vertex>: writes the logarithmic gl_FragDepth so
// this surface compares depth on the same scale as every other material.
#include <logdepthbuf_pars_fragment>

void main() {
  #include <logdepthbuf_fragment>

  vec3 base = texture2D(uRgb, vUv).rgb;
  vec3 shaded = texture2D(uHillshade, vUv).rgb;
  base = mix(base, shaded, uUseHillshade);

  vec3 outColor = base;

  if (uOverlayEnabled > 0.5) {
    vec4 thematic = texture2D(uThematic, vUv);
    float rawCls = texture2D(uRawClass, vUv).r;
    float classSource = mix(thematic.r, rawCls, uUseRawClass);
    float cls = floor(classSource * 255.0 + 0.5);
    float conf = thematic.g;
    float flagBit0 = step(0.5, thematic.a * 255.0);

    vec4 lutColor = texture2D(uLut, vec2((cls + 0.5) / 256.0, 0.5));

    if (uView < 0.5) {
      // LUT views: 'coarse', 'display', 'raw'.
      float alpha = lutColor.a * uOverlayOpacity;
      float unflaggedCropland =
          step(9.5, cls) * (1.0 - step(10.5, cls)) * (1.0 - flagBit0) * uDimUnflagged;
      alpha *= mix(1.0, 0.55, unflaggedCropland);
      alpha *= mix(1.0, clamp(0.25 + 0.75 * conf, 0.0, 1.0), uConfidenceModulation);
      outColor = mix(base, neonColor(lutColor.rgb), clamp(alpha, 0.0, 1.0));
    } else if (uView < 1.5) {
      // Binary cropland mask (display classes 10..23).
      float isCrop = step(9.5, cls) * (1.0 - step(23.5, cls));
      float hasData = step(0.5, cls);
      vec3 overlay = neonColor(mix(uNonCropColor, uCropColor, isCrop));
      float alpha = hasData * mix(0.22, 0.85, isCrop) * uOverlayOpacity;
      outColor = mix(base, overlay, clamp(alpha, 0.0, 1.0));
    } else {
      // Confidence grey ramp, only where crop information exists.
      float hasInfo = step(9.5, cls) * step(0.0039, conf);
      outColor = mix(base, vec3(conf), hasInfo * uOverlayOpacity);
    }
  }

  gl_FragColor = vec4(outColor, 1.0);

  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

/**
 * Builds the classification overlay material the terrain meshes apply.
 *
 * Uniforms (mutate directly or via the setOverlay* helpers):
 *   uRgb, uHillshade      base imagery (sRGB textures)
 *   uUseHillshade         0 = RGB base, 1 = RGB+hillshade base
 *   uThematic             packed RGBA8 data texture (NoColorSpace, NEAREST)
 *   uRawClass             raw crop-class texture, uUseRawClass switches source
 *   uLut                  256x1 class colour LUT
 *   uOverlayEnabled       0/1 master switch
 *   uOverlayOpacity       overlay strength
 *   uConfidenceModulation modulate overlay alpha by the G-byte confidence
 *   uDimUnflagged         'display' mode only: dim unresolved cropland whose
 *                         A-flag bit0 is 0
 *   uView                 0 = LUT views, 1 = binary cropland, 2 = confidence
 *   uCropColor/uNonCropColor   binary-view colours
 *
 * Fog support follows the scene (material.fog = true, standard fog uniforms).
 */
export function makeClassificationOverlayMaterial(
  rgbTex: THREE.Texture,
  thematicTex: THREE.Texture,
  opts: OverlayMaterialOptions = {},
): THREE.ShaderMaterial {
  const enforceDataTexture = (tex: THREE.Texture): void => {
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.needsUpdate = true;
  };
  enforceDataTexture(thematicTex);

  const lutTex = opts.lutTex ?? createThematicLutTexture();
  enforceDataTexture(lutTex);

  let rawTex = opts.rawTex ?? null;
  if (!rawTex) {
    // 1x1 transparent fallback: class 0 -> LUT alpha 0 -> no overlay change.
    rawTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
    enforceDataTexture(rawTex);
    rawTex.needsUpdate = true;
  }
  enforceDataTexture(rawTex);

  const cropColor = new THREE.Color(0x59c26b);
  const nonCropColor = new THREE.Color(0x9aa4ad);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uRgb: { value: rgbTex },
      uHillshade: { value: rgbTex }, // replaced when hillshade arrives
      uUseHillshade: { value: opts.baseView === 'rgb_hillshade' ? 1 : 0 },
      uThematic: { value: thematicTex },
      uRawClass: { value: rawTex },
      uUseRawClass: { value: 0 },
      uLut: { value: lutTex },
      uOverlayEnabled: { value: 1 },
      uOverlayOpacity: { value: opts.overlayOpacity ?? 0.85 },
      uConfidenceModulation: { value: opts.confidenceModulation ? 1 : 0 },
      uDimUnflagged: { value: opts.view === 'display' ? 1 : 0 },
      uView: { value: viewToShaderMode(opts.view ?? 'display') },
      uCropColor: { value: cropColor },
      uNonCropColor: { value: nonCropColor },
      fogColor: { value: new THREE.Color(0xb9cfe2) },
      fogNear: { value: 2500 },
      fogFar: { value: 12000 },
    },
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    fog: true,
    // Depth bias (task 6): this material IS the terrain surface — the RGB
    // base and the classification overlay are composed in one shader on one
    // mesh, so there is no coplanar decal pair today. The positive offset
    // nudges the surface a hair back in the depth buffer so everything that
    // is intentionally lifted above it (field boundary lines, hover highlight,
    // crop instances) always wins the depth test, even where geometry is
    // nearly tangent to the surface at grazing view angles.
    polygonOffset: true,
    polygonOffsetFactor: 1,
    polygonOffsetUnits: 1,
    // side stays the ShaderMaterial default (FrontSide, task 8): terrain
    // backfaces must never render — the underside seen from below the
    // mountains is covered by the tile skirts instead (TerrainTileManager).
  });
  return material;
}

/** Switches the base imagery (uniform switch, no recompile). */
export function setOverlayBaseView(material: THREE.ShaderMaterial, view: OverlayBaseView): void {
  setUniform(material, 'uUseHillshade', view === 'rgb_hillshade' ? 1 : 0);
}

/** Points the base switch at the hillshade texture (call once after load). */
export function setOverlayHillshadeTexture(
  material: THREE.ShaderMaterial,
  hillshade: THREE.Texture,
): void {
  setUniform(material, 'uHillshade', hillshade);
}

/** Sets the thematic view mode (uniform switch, no recompile). */
export function setOverlayViewMode(material: THREE.ShaderMaterial, mode: ThematicViewMode): void {
  setUniform(material, 'uView', viewToShaderMode(mode));
  setUniform(material, 'uUseRawClass', mode === 'raw' ? 1 : 0);
  setUniform(material, 'uDimUnflagged', mode === 'display' ? 1 : 0);
}

/** Overlay strength 0..1. */
export function setOverlayOpacity(material: THREE.ShaderMaterial, opacity: number): void {
  setUniform(material, 'uOverlayOpacity', Math.min(1, Math.max(0, opacity)));
}

/** Toggles overlay entirely (LOW_POWER precomposed base uses 0). */
export function setOverlayEnabled(material: THREE.ShaderMaterial, enabled: boolean): void {
  setUniform(material, 'uOverlayEnabled', enabled ? 1 : 0);
}

/** Toggles confidence modulation of the overlay alpha. */
export function setOverlayConfidenceModulation(
  material: THREE.ShaderMaterial,
  enabled: boolean,
): void {
  setUniform(material, 'uConfidenceModulation', enabled ? 1 : 0);
}

/** Supplies the raw crop-class texture (enables the 'raw' view). */
export function setOverlayRawTexture(
  material: THREE.ShaderMaterial,
  rawTex: THREE.Texture | null,
): void {
  if (rawTex) {
    setUniform(material, 'uRawClass', rawTex);
  }
}

/* ------------------------------------------------------------------------ */
/* 2D canvas compositor (fallback + LOW_POWER share this)                    */
/* ------------------------------------------------------------------------ */

export interface ComposeBaseView {
  /** Base RGB imagery (already-decoded HTMLImage/ImageBitmap/Canvas). */
  rgb: CanvasImageSource;
  /** Pre-multiplied hillshade imagery; required for the hillshade base. */
  hillshade?: CanvasImageSource | null;
  /** true = use the hillshade imagery as base (default false = plain RGB). */
  useHillshade?: boolean;
  /** Output canvas width; defaults to the source width (capped at AOI grid). */
  width?: number;
  height?: number;
}

export interface ComposeOverlayOptions {
  /** 'none' renders the base only. */
  view: ThematicViewMode | 'none';
  /** Overlay strength 0..1. */
  opacity: number;
  /** Decoded thematic RGBA8 (from GlobalTextureManager.thematicImageData). */
  thematic: ThematicImageData;
  /** Decoded raw classes for the 'raw' view (falls back to thematic R). */
  raw?: ThematicImageData | null;
  /** Modulate overlay alpha by confidence (default false). */
  confidenceModulation?: boolean;
}

/**
 * Composes base imagery + classification overlay into a fresh 2D canvas.
 * Pure CPU (2D canvas only — no WebGL), shared by Fallback2D and the
 * LOW_POWER precomposed path. Pixel (0,0) of the source images is the NW
 * AOI corner, so destination pixels map linearly onto thematic pixels.
 */
export function composeToCanvas(
  baseView: ComposeBaseView,
  overlayOpts: ComposeOverlayOptions,
): HTMLCanvasElement {
  const width = Math.max(1, Math.min(Math.floor(baseView.width ?? GRID_SIZE_PX), GRID_SIZE_PX));
  const height = Math.max(1, Math.min(Math.floor(baseView.height ?? width), GRID_SIZE_PX));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('composeToCanvas: 2D context unavailable');
  }

  const baseSource =
    baseView.useHillshade && baseView.hillshade ? baseView.hillshade : baseView.rgb;
  ctx.drawImage(baseSource, 0, 0, width, height);

  const thematic = overlayOpts.thematic;
  const view = overlayOpts.view;
  if (
    view === 'none' ||
    overlayOpts.opacity <= 0 ||
    thematic.width === 0 ||
    thematic.height === 0
  ) {
    return canvas;
  }

  const raw = overlayOpts.raw ?? null;
  const frame = ctx.getImageData(0, 0, width, height);
  const out = frame.data;
  const opacity = Math.min(1, Math.max(0, overlayOpts.opacity));

  for (let y = 0; y < height; y += 1) {
    const srcRow = Math.min(thematic.height - 1, Math.floor((y * thematic.height) / height));
    for (let x = 0; x < width; x += 1) {
      const srcCol = Math.min(thematic.width - 1, Math.floor((x * thematic.width) / width));
      const t = decodeThematicRgba(thematic.data, (srcRow * thematic.width + srcCol) * 4);
      const rawClass = raw
        ? raw.data[(srcRow * raw.width + srcCol) * 4] ?? t.displayClass
        : t.displayClass;
      const cls = overlayOpts.view === 'raw' ? rawClass : t.displayClass;

      let a = 0;
      let r = 0;
      let g = 0;
      let b = 0;

      if (view === 'cropland') {
        if (cls === 0) {
          continue;
        }
        const crop = isCropClass(cls);
        a = (crop ? 0.85 : 0.22) * opacity;
        r = crop ? 0x59 : 0x9a;
        g = crop ? 0xc2 : 0xa4;
        b = crop ? 0x6b : 0xad;
      } else if (view === 'confidence') {
        if (cls < 10 || t.confidence === 0) {
          continue;
        }
        const grey = Math.round(t.confidence * 2.55);
        a = opacity;
        r = grey;
        g = grey;
        b = grey;
      } else if (view === 'display' && cls === 10 && !hasTemporaryCropFlag(t.flags)) {
        // Display mode: dim unflagged unresolved cropland (A-flag bit0).
        a = 0.55 * lutAlpha(cls) * opacity;
        const c = lutColor(cls);
        r = c[0];
        g = c[1];
        b = c[2];
      } else {
        if (cls === 0) {
          continue;
        }
        const lutIndex = cls * 4;
        const lut = LUT_RGBA;
        a = (lut[lutIndex + 3] ?? 0) * opacity * (1 / 255);
        if (a <= 0) {
          continue;
        }
        r = lut[lutIndex] ?? 0;
        g = lut[lutIndex + 1] ?? 0;
        b = lut[lutIndex + 2] ?? 0;
      }

      if (overlayOpts.confidenceModulation && view !== 'confidence') {
        a *= 0.25 + 0.75 * (t.confidence / 100);
      }

      const di = (y * width + x) * 4;
      const outA = a * 255;
      // Source-over blend onto the (opaque) base.
      out[di] = Math.round(r * a + (out[di] ?? 0) * (1 - a));
      out[di + 1] = Math.round(g * a + (out[di + 1] ?? 0) * (1 - a));
      out[di + 2] = Math.round(b * a + (out[di + 2] ?? 0) * (1 - a));
      out[di + 3] = 255;
    }
  }

  ctx.putImageData(frame, 0, 0);
  return canvas;
}

const LUT_RGBA = buildClassLutRgba();

function lutColor(id: number): [number, number, number] {
  const i = id * 4;
  return [LUT_RGBA[i] ?? 0, LUT_RGBA[i + 1] ?? 0, LUT_RGBA[i + 2] ?? 0];
}

function lutAlpha(id: number): number {
  return (LUT_RGBA[id * 4 + 3] ?? 0) / 255;
}

/** CSS colour for a display id (re-exported for legend/fallback use). */
export { classIdToCssColor };
