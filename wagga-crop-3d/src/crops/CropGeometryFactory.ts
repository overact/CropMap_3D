import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * Registry-driven crop/vegetation geometry for the Wagga layers.
 *
 * Amendment 2025-08 (goal §16): every map class owns a DISTINCT procedural
 * silhouette (no more one-folded-blade-for-everything) and a strong per-class
 * hue, so class separation survives from 16 m to 14 km. The class →
 * geometry/colour/legend mapping is registry-driven: a validated fine class
 * (canola, pulses) plugs in by adding one registry entry and one builder.
 *
 * Non-negotiable honesty rules still hold: one instance is a visual cluster,
 * never a real plant, and no class is relabelled. Canola/pulses/maize remain
 * catalogue-only styles until (or, for maize, permanently) excluded from map
 * instance layers by the §6 enable gate.
 */

/** All classes with 3D representations (map layers + catalogue-only styles). */
export type CropGroup =
  | "cereal"
  | "maize"
  | "broadleaf"
  | "grass"
  | "tree"
  | "canola"
  | "pulses";

export interface CropClassInfo {
  label: string;
  note: string;
  /** May appear in AOI instance layers (data-backed or gate-approved). */
  mapLayer: boolean;
  /** Initial per-class layer visibility (tree ships default-off per goal §20). */
  defaultEnabled: boolean;
}

/**
 * Single source of truth for class metadata. Map-layer membership of crop
 * classes is additionally gated by stats/crop_model_enable.json (§6 rules);
 * `mapLayer: false` classes never appear in the instance pipeline.
 */
export const CROP_CLASS_REGISTRY: Record<CropGroup, CropClassInfo> = {
  cereal: {
    label: "Winter cereal",
    note: "generic cereal — not wheat/barley identification",
    mapLayer: true,
    defaultEnabled: true,
  },
  broadleaf: {
    label: "Other temporary crop",
    note: "generic broadleaf — not canola/pulses identification",
    mapLayer: true,
    defaultEnabled: true,
  },
  grass: {
    label: "Grassland / pasture",
    note: "grassland / pasture proxy (WorldCover class 5)",
    mapLayer: true,
    defaultEnabled: true,
  },
  tree: {
    label: "Tree cover",
    note: "non-crop land cover (WorldCover class 3); layer default off",
    mapLayer: true,
    defaultEnabled: false,
  },
  maize: {
    label: "Maize example",
    note: "catalogue style only — 0.28 km² fails the §6 dedicated-model gate",
    mapLayer: false,
    defaultEnabled: false,
  },
  canola: {
    label: "Canola example",
    note: "catalogue style only — awaits validated fine classification",
    mapLayer: false,
    defaultEnabled: false,
  },
  pulses: {
    label: "Pulses example",
    note: "catalogue style only — awaits validated fine classification",
    mapLayer: false,
    defaultEnabled: false,
  },
};

/** Groups the instance pipeline may render (subset of registry by design). */
export const MAP_LAYER_GROUPS: readonly CropGroup[] = (
  Object.keys(CROP_CLASS_REGISTRY) as CropGroup[]
).filter((group) => CROP_CLASS_REGISTRY[group].mapLayer);

/** Strong, mutually separable hues — colour carries class identity at range. */
export const GROUP_COLORS: Record<CropGroup, number> = {
  cereal: 0xd9a93f,
  maize: 0x86b93e,
  broadleaf: 0x2e7d46,
  grass: 0x7c8f4a,
  tree: 0x4a7038,
  canola: 0xe6c84b,
  pulses: 0x9fbf6b,
};

const PALETTE = {
  cerealStem: 0x8d8f4a,
  cerealLeaf: 0x9aa84f,
  cerealHead: 0xe3b84e,
  maizeStem: 0x6f8f3a,
  maizeLeaf: 0x86b93e,
  maizeLeafLight: 0x9cc752,
  maizeTassel: 0xc9a04f,
  broadleafStem: 0x3a6b3a,
  broadleafDark: 0x2e7d46,
  broadleafLight: 0x4f9a55,
  grassDark: 0x7c8f4a,
  grassLight: 0x9aa75e,
  treeTrunk: 0x6b4f35,
  treeCrown: 0x4a7038,
  treeCrownLight: 0x5d8244,
  canolaStem: 0x7fa04a,
  canolaFlower: 0xe6c84b,
  pulsesStem: 0x8ba75a,
  pulsesPod: 0xb9c46a,
} as const;

/** Fixed visual height presets in metres (goal §17; tree added by amendment). */
export const CROP_HEIGHTS_M: Record<CropGroup, number> = {
  cereal: 0.9,
  springCereals: 0.9,
  maize: 2.2,
  broadleaf: 0.75,
  canola: 1.2,
  pulses: 0.6,
  grass: 0.25,
  tree: 9.0,
} as Record<CropGroup, number>;

function addVertexColor(geometry: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const count = geometry.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return geometry;
}

function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared = parts.map((part) => {
    const geometry = part.index ? part.toNonIndexed() : part;
    if (geometry !== part) part.dispose();
    if (!geometry.getAttribute("normal")) geometry.computeVertexNormals();
    geometry.deleteAttribute("uv");
    return geometry;
  });
  const merged = mergeGeometries(prepared, false);
  prepared.forEach((part) => part.dispose());
  if (!merged) throw new Error("failed to merge procedural crop geometry");
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Pointed folded ribbon with a raised centre rib. Nine triangles, readable
 * from oblique map views without transparent textures.
 */
function leafBlade(length: number, width: number, rise: number, color: number): THREE.BufferGeometry {
  const x1 = length * 0.3;
  const x2 = length * 0.7;
  const y1 = rise * 0.72;
  const y2 = rise;
  const tipY = rise * 0.35;
  const w1 = width * 0.72;
  const positions = new Float32Array([
    0, 0, 0, x1, y1, width, x1, y1 + width * 0.16, 0,
    0, 0, 0, x1, y1 + width * 0.16, 0, x1, y1, -width,
    x1, y1, width, x2, y2, w1, x2, y2 + width * 0.12, 0,
    x1, y1, width, x2, y2 + width * 0.12, 0, x1, y1 + width * 0.16, 0,
    x1, y1 + width * 0.16, 0, x2, y2 + width * 0.12, 0, x1, y1, -width,
    x1, y1, -width, x2, y2 + width * 0.12, 0, x2, y2, -w1,
    x2, y2, w1, length, tipY, 0, x2, y2 + width * 0.12, 0,
    x2, y2 + width * 0.12, 0, length, tipY, 0, x2, y2, -w1,
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return addVertexColor(geometry, color);
}

function placeLeaf(
  length: number,
  width: number,
  rise: number,
  baseY: number,
  azimuth: number,
  tilt: number,
  color: number,
  x = 0,
  z = 0,
): THREE.BufferGeometry {
  const leaf = leafBlade(length, width, rise, color);
  leaf.rotateZ(tilt);
  leaf.rotateY(azimuth);
  leaf.translate(x, baseY, z);
  return leaf;
}

/** A four-triangle folded upright blade used as dense stand vegetation. */
function standBladeGeometry(
  height: number,
  halfWidth: number,
  bend: number,
  color: number,
): THREE.BufferGeometry {
  const positions = new Float32Array([
    0, 0, 0, -halfWidth, height * 0.42, bend * 0.22, 0, height * 0.55, bend * 0.1,
    0, 0, 0, 0, height * 0.55, bend * 0.1, halfWidth, height * 0.42, bend * 0.22,
    -halfWidth, height * 0.42, bend * 0.22, 0, height, bend, 0, height * 0.55, bend * 0.1,
    0, height * 0.55, bend * 0.1, 0, height, bend, halfWidth, height * 0.42, bend * 0.22,
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return addVertexColor(geometry, color);
}

/**
 * Far-marker silhouette: a single flat tapered quad (2 triangles). Two
 * crossed quads per marker = 4 triangles instead of the previous 8, halving
 * the vertex workload for the AOI-wide 72k-marker layer. At overview and
 * crop-focus altitudes the difference is sub-pixel; near blades keep the
 * detailed stand geometry.
 */
function markerBladeGeometry(height: number, width: number, color: number): THREE.BufferGeometry {
  const w0 = width * 0.5;
  const w1 = width * 0.28;
  const positions = new Float32Array([
    -w0, 0, 0,
    w0, 0, 0,
    w1, height, 0,
    -w0, 0, 0,
    w1, height, 0,
    -w1, height, 0,
  ]);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  return addVertexColor(geometry, color);
}

// ---------------------------------------------------------------------------
// Detailed cluster geometry (catalogue + very close range)
// ---------------------------------------------------------------------------

function cerealGeometry(lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const plants = lowPower ? 5 : 8;
  const stemH = 0.66;
  const headH = 0.24;
  for (let i = 0; i < plants; i++) {
    const ring = i === 0 ? 0 : Math.ceil(i / 4);
    const angle = i === 0 ? 0 : ((i - 1) / 4) * Math.PI * 2 + ring * 0.35;
    const radius = i === 0 ? 0 : ring * 0.34;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const stem = addVertexColor(
      new THREE.CylinderGeometry(0.008, 0.014, stemH, lowPower ? 4 : 5),
      PALETTE.cerealStem,
    );
    stem.translate(x, stemH / 2, z);
    parts.push(stem);
    const head = addVertexColor(
      new THREE.ConeGeometry(0.038, headH, lowPower ? 4 : 6),
      PALETTE.cerealHead,
    );
    head.translate(x, stemH + headH / 2, z);
    parts.push(head);
    if (!lowPower || i % 2 === 0) {
      parts.push(placeLeaf(0.26, 0.04, 0.055, 0.18, angle + 0.7, 0.32, PALETTE.cerealLeaf, x, z));
    }
  }
  const blades = lowPower ? 10 : 18;
  for (let i = 0; i < blades; i++) {
    const angle = (i / blades) * Math.PI * 2 + (i % 3) * 0.16;
    const ringRadius = 0.22 + (i % 3) * 0.2;
    const blade = leafBlade(0.68 + (i % 3) * 0.1, 0.055, 0.13, PALETTE.cerealLeaf);
    blade.rotateZ(Math.PI / 2 - 0.24 + (i % 3) * 0.1);
    blade.rotateY(angle);
    blade.translate(Math.cos(angle) * ringRadius, 0, Math.sin(angle) * ringRadius);
    parts.push(blade);
  }
  return mergeParts(parts);
}

function maizeGeometry(lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const plants = lowPower ? 2 : 4;
  const offsets: ReadonlyArray<readonly [number, number]> = [
    [-0.14, -0.11],
    [0.14, 0.1],
    [-0.13, 0.15],
    [0.15, -0.15],
  ];
  for (let i = 0; i < plants; i++) {
    const [x, z] = offsets[i] ?? [0, 0];
    const phase = i * 1.37;
    const stalkH = 1.84;
    const stalk = addVertexColor(
      new THREE.CylinderGeometry(0.022, 0.044, stalkH, lowPower ? 5 : 7),
      PALETTE.maizeStem,
    );
    stalk.translate(x, stalkH / 2, z);
    parts.push(stalk);
    const leaves = lowPower ? 3 : 6;
    for (let j = 0; j < leaves; j++) {
      const baseY = 0.38 + j * (1.12 / Math.max(1, leaves - 1));
      const length = 0.52 - j * 0.025;
      parts.push(
        placeLeaf(
          length,
          0.075,
          0.1,
          baseY,
          phase + j * 2.18,
          -0.12 - j * 0.025,
          j % 2 === 0 ? PALETTE.maizeLeaf : PALETTE.maizeLeafLight,
          x,
          z,
        ),
      );
    }
    const tassel = addVertexColor(
      new THREE.ConeGeometry(0.075, 0.36, lowPower ? 4 : 6),
      PALETTE.maizeTassel,
    );
    tassel.translate(x, 2.02, z);
    parts.push(tassel);
  }
  return mergeParts(parts);
}

function broadleafGeometry(lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const plants = lowPower ? 2 : 4;
  for (let i = 0; i < plants; i++) {
    const angle = (i / plants) * Math.PI * 2 + 0.25;
    const radius = i === 0 ? 0 : 0.24;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const stemH = 0.34 + (i % 2) * 0.05;
    const stem = addVertexColor(
      new THREE.CylinderGeometry(0.018, 0.03, stemH, lowPower ? 4 : 5),
      PALETTE.broadleafStem,
    );
    stem.translate(x, stemH / 2, z);
    parts.push(stem);
    const leaves = lowPower ? 4 : 7;
    for (let j = 0; j < leaves; j++) {
      const fan = angle + (j / leaves) * Math.PI * 2 + i * 0.42;
      parts.push(
        placeLeaf(
          0.42 - (j % 3) * 0.025,
          0.145 - (j % 2) * 0.015,
          0.075,
          0.2 + (j % 3) * 0.09,
          fan,
          j < 3 ? 0.12 : -0.13,
          j % 2 === 0 ? PALETTE.broadleafDark : PALETTE.broadleafLight,
          x,
          z,
        ),
      );
    }
    const crown = addVertexColor(
      new THREE.IcosahedronGeometry(lowPower ? 0.09 : 0.12, 0),
      PALETTE.broadleafLight,
    );
    crown.scale(1.5, 0.72, 1.25);
    crown.translate(x, 0.66, z);
    parts.push(crown);
  }
  return mergeParts(parts);
}

function grassGeometry(lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const blades = lowPower ? 8 : 14;
  for (let i = 0; i < blades; i++) {
    const angle = (i / blades) * Math.PI * 2 + (i % 3) * 0.18;
    const radius = 0.05 + (i % 4) * 0.035;
    const blade = leafBlade(
      0.28 + (i % 3) * 0.035,
      0.038,
      0.055,
      i % 2 ? PALETTE.grassDark : PALETTE.grassLight,
    );
    blade.rotateZ(Math.PI / 2 - 0.23 + (i % 3) * 0.1);
    blade.rotateY(angle);
    blade.translate(Math.cos(angle) * radius, 0, Math.sin(angle) * radius);
    parts.push(blade);
  }
  const merged = mergeParts(parts);
  merged.computeBoundingBox();
  const currentHeight = Math.max(merged.boundingBox!.max.y - merged.boundingBox!.min.y, 1e-6);
  merged.translate(0, -merged.boundingBox!.min.y, 0);
  merged.scale(1, 0.25 / currentHeight, 1);
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  return merged;
}

/** Simplified low-poly tree: trunk + two stacked crown blobs (~9 m). */
function treeGeometry(lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const trunkH = 2.8;
  const trunk = addVertexColor(
    new THREE.CylinderGeometry(0.16, 0.3, trunkH, lowPower ? 4 : 5),
    PALETTE.treeTrunk,
  );
  trunk.translate(0, trunkH / 2, 0);
  parts.push(trunk);
  const lower = addVertexColor(
    new THREE.IcosahedronGeometry(2.4, 0),
    PALETTE.treeCrown,
  );
  lower.scale(1.2, 0.85, 1.2);
  lower.translate(0, 4.6, 0);
  parts.push(lower);
  const upper = addVertexColor(
    new THREE.IcosahedronGeometry(lowPower ? 1.5 : 1.8, 0),
    PALETTE.treeCrownLight,
  );
  upper.translate(0, 7.3, 0);
  parts.push(upper);
  return mergeParts(parts);
}

/** Slender stem + flat yellow umbel — the canola style example. */
function canolaGeometry(lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const plants = lowPower ? 2 : 4;
  for (let i = 0; i < plants; i++) {
    const angle = (i / plants) * Math.PI * 2;
    const radius = i === 0 ? 0 : 0.18;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const stemH = 0.85 + (i % 2) * 0.12;
    const stem = addVertexColor(
      new THREE.CylinderGeometry(0.008, 0.016, stemH, 4),
      PALETTE.canolaStem,
    );
    stem.translate(x, stemH / 2, z);
    parts.push(stem);
    const umbel = addVertexColor(
      new THREE.IcosahedronGeometry(lowPower ? 0.1 : 0.14, 0),
      PALETTE.canolaFlower,
    );
    umbel.scale(1.3, 0.5, 1.3);
    umbel.translate(x, stemH + 0.06, z);
    parts.push(umbel);
    if (!lowPower) {
      parts.push(placeLeaf(0.2, 0.05, 0.04, 0.25, angle + 0.8, 0.4, PALETTE.canolaStem, x, z));
    }
  }
  return mergeParts(parts);
}

/** Short stem + hanging pods — the pulses style example. */
function pulsesGeometry(lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const plants = lowPower ? 2 : 3;
  for (let i = 0; i < plants; i++) {
    const angle = (i / plants) * Math.PI * 2 + 0.5;
    const radius = i === 0 ? 0 : 0.15;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const stemH = 0.42 + (i % 2) * 0.06;
    const stem = addVertexColor(
      new THREE.CylinderGeometry(0.01, 0.02, stemH, 4),
      PALETTE.pulsesStem,
    );
    stem.translate(x, stemH / 2, z);
    parts.push(stem);
    const pods = lowPower ? 1 : 2;
    for (let j = 0; j < pods; j++) {
      const pod = addVertexColor(
        new THREE.ConeGeometry(0.035, 0.16, 4),
        PALETTE.pulsesPod,
      );
      pod.rotateZ(Math.PI / 2 + 0.5 + j * 0.6);
      pod.rotateY(angle + j * 1.7);
      pod.translate(x, stemH - 0.05 - j * 0.08, z);
      parts.push(pod);
    }
    parts.push(placeLeaf(0.16, 0.06, 0.03, 0.18, angle + 1.1, 0.25, PALETTE.pulsesStem, x, z));
  }
  return mergeParts(parts);
}

// ---------------------------------------------------------------------------
// Map-range silhouettes — one DISTINCT recipe per class. The same geometry is
// used for near-range stand cards and far-range distribution markers, so the
// LOD boundary is continuous (stride thinning only, no shape pop).
// ---------------------------------------------------------------------------

function cerealStand(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const stemH = 0.62;
  for (let i = 0; i < 3; i++) {
    const angle = (i / 3) * Math.PI * 2 + 0.4;
    const radius = i === 0 ? 0 : 0.09;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const stem = addVertexColor(
      new THREE.CylinderGeometry(0.01, 0.016, stemH, 4),
      PALETTE.cerealStem,
    );
    stem.translate(x, stemH / 2, z);
    parts.push(stem);
    const head = addVertexColor(new THREE.ConeGeometry(0.045, 0.28, 4), PALETTE.cerealHead);
    head.translate(x, stemH + 0.14, z);
    parts.push(head);
  }
  const blade = leafBlade(0.55, 0.05, 0.1, PALETTE.cerealLeaf);
  blade.rotateZ(Math.PI / 2 - 0.3);
  blade.rotateY(1.1);
  blade.translate(0.05, 0.12, 0);
  parts.push(blade);
  return mergeParts(parts);
}

function maizeStand(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const stalkH = 1.7;
  const stalk = addVertexColor(new THREE.CylinderGeometry(0.024, 0.05, stalkH, 5), PALETTE.maizeStem);
  stalk.translate(0, stalkH / 2, 0);
  parts.push(stalk);
  for (let j = 0; j < 3; j++) {
    parts.push(
      placeLeaf(0.62 - j * 0.08, 0.085, 0.14, 0.5 + j * 0.42, j * 2.3, -0.14, j % 2 ? PALETTE.maizeLeafLight : PALETTE.maizeLeaf),
    );
  }
  const tassel = addVertexColor(new THREE.ConeGeometry(0.07, 0.34, 4), PALETTE.maizeTassel);
  tassel.translate(0, stalkH + 0.17, 0);
  parts.push(tassel);
  return mergeParts(parts);
}

function broadleafStand(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const stemH = 0.3;
  const stem = addVertexColor(new THREE.CylinderGeometry(0.016, 0.03, stemH, 4), PALETTE.broadleafStem);
  stem.translate(0, stemH / 2, 0);
  parts.push(stem);
  // Wide flat rosette: long, near-horizontal leaves fanning outward so the
  // silhouette reads clearly wider than cereal/grass blades.
  for (let j = 0; j < 4; j++) {
    const angle = (j / 4) * Math.PI * 2;
    const radius = 0.12;
    const leaf = leafBlade(0.62 - j * 0.05, 0.2, 0.09, j % 2 ? PALETTE.broadleafLight : PALETTE.broadleafDark);
    // Near-horizontal fan (leafBlade lies flat along +x at tilt ≈ 0).
    leaf.rotateZ(0.06 + j * 0.05);
    leaf.rotateY(angle);
    leaf.translate(Math.cos(angle) * radius, stemH + 0.02 + (j % 2) * 0.08, Math.sin(angle) * radius);
    parts.push(leaf);
  }
  const crown = addVertexColor(new THREE.IcosahedronGeometry(0.13, 0), PALETTE.broadleafLight);
  crown.scale(1.9, 0.6, 1.7);
  crown.translate(0, 0.42, 0);
  parts.push(crown);
  return mergeParts(parts);
}

function grassStand(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 3; i++) {
    const blade = standBladeGeometry(0.25 - (i % 2) * 0.05, 0.028, 0.07, i % 2 ? PALETTE.grassDark : PALETTE.grassLight);
    blade.rotateY((i / 3) * Math.PI * 2 + i * 0.3);
    blade.translate(Math.cos(i * 2.1) * 0.04, 0, Math.sin(i * 2.1) * 0.04);
    parts.push(blade);
  }
  return mergeParts(parts);
}

function treeStand(lowPower: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const trunkH = 2.6;
  const trunk = addVertexColor(
    new THREE.CylinderGeometry(0.14, 0.26, trunkH, lowPower ? 4 : 5),
    PALETTE.treeTrunk,
  );
  trunk.translate(0, trunkH / 2, 0);
  parts.push(trunk);
  const crown = addVertexColor(new THREE.IcosahedronGeometry(2.6, 0), PALETTE.treeCrown);
  crown.scale(1.15, 1.5, 1.15);
  crown.translate(0, 5.4, 0);
  parts.push(crown);
  return mergeParts(parts);
}

function canolaStand(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const stemH = 0.9;
  const stem = addVertexColor(new THREE.CylinderGeometry(0.01, 0.02, stemH, 4), PALETTE.canolaStem);
  stem.translate(0, stemH / 2, 0);
  parts.push(stem);
  const umbel = addVertexColor(new THREE.IcosahedronGeometry(0.16, 0), PALETTE.canolaFlower);
  umbel.scale(1.3, 0.55, 1.3);
  umbel.translate(0, stemH + 0.07, 0);
  parts.push(umbel);
  const leaf = leafBlade(0.24, 0.06, 0.05, PALETTE.canolaStem);
  leaf.rotateZ(Math.PI / 2 - 0.35);
  leaf.rotateY(0.7);
  leaf.translate(0.02, 0.2, 0);
  parts.push(leaf);
  return mergeParts(parts);
}

function pulsesStand(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const stemH = 0.4;
  const stem = addVertexColor(new THREE.CylinderGeometry(0.012, 0.024, stemH, 4), PALETTE.pulsesStem);
  stem.translate(0, stemH / 2, 0);
  parts.push(stem);
  for (let j = 0; j < 2; j++) {
    const pod = addVertexColor(new THREE.ConeGeometry(0.04, 0.18, 4), PALETTE.pulsesPod);
    pod.rotateZ(Math.PI / 2 + 0.45 + j * 0.55);
    pod.rotateY(j * 1.9);
    pod.translate(0, stemH - 0.04 - j * 0.07, 0);
    parts.push(pod);
  }
  const leaf = leafBlade(0.18, 0.07, 0.035, PALETTE.pulsesStem);
  leaf.rotateZ(Math.PI / 2 - 0.2);
  leaf.rotateY(2.4);
  leaf.translate(0.02, 0.12, 0);
  parts.push(leaf);
  return mergeParts(parts);
}

function normalizeHeight(geometry: THREE.BufferGeometry, targetHeight: number): THREE.BufferGeometry {
  geometry.computeBoundingBox();
  const current = Math.max(geometry.boundingBox!.max.y - geometry.boundingBox!.min.y, 1e-6);
  geometry.translate(0, -geometry.boundingBox!.min.y, 0);
  geometry.scale(1, targetHeight / current, 1);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

export interface CropModelSet {
  /** Detailed crop clusters for the explicit catalogue and very close range. */
  near: Map<CropGroup, THREE.BufferGeometry>;
  /**
   * Map-range silhouette per class, used for near-range stand cards.
   */
  stand: Map<CropGroup, THREE.BufferGeometry>;
  /** Geometry height in metres (marker scale normalisation). */
  standHeight: Map<CropGroup, number>;
  /**
   * Cheap class-proportioned far-marker silhouette (a few triangles) so the
   * AOI-wide distribution layer stays dense AND affordable; tree reuses its
   * sparse stand geometry.
   */
  marker: Map<CropGroup, THREE.BufferGeometry>;
  materials: Map<CropGroup, THREE.Material>;
  dispose(): void;
}

function standBuilder(group: CropGroup, lowPower: boolean): THREE.BufferGeometry {
  switch (group) {
    case "cereal":
      return cerealStand();
    case "maize":
      return maizeStand();
    case "broadleaf":
      return broadleafStand();
    case "grass":
      return grassStand();
    case "tree":
      return treeStand(lowPower);
    case "canola":
      return canolaStand();
    case "pulses":
      return pulsesStand();
  }
}

/**
 * Far distribution marker: two crossed flat quads with the class's
 * proportions and hue (4 triangles for crops; tree reuses its sparse stand).
 * Cheap enough to draw the AOI-wide baseline densely at every altitude.
 */
function markerBuilder(group: CropGroup, lowPower: boolean): THREE.BufferGeometry {
  if (group === "tree") return treeStand(lowPower);
  const recipes: Record<Exclude<CropGroup, "tree">, Array<{ height: number; width: number; bend: number; color: number }>> = {
    cereal: [
      { height: 0.9, width: 0.055, bend: 0.24, color: PALETTE.cerealHead },
      { height: 0.72, width: 0.045, bend: 0.18, color: PALETTE.cerealLeaf },
    ],
    maize: [
      { height: 2.2, width: 0.1, bend: 0.5, color: PALETTE.maizeLeaf },
      { height: 1.8, width: 0.08, bend: 0.38, color: PALETTE.maizeLeafLight },
    ],
    broadleaf: [
      { height: 0.75, width: 0.3, bend: 0.3, color: PALETTE.broadleafDark },
      { height: 0.6, width: 0.24, bend: 0.24, color: PALETTE.broadleafLight },
    ],
    grass: [
      { height: 0.25, width: 0.035, bend: 0.06, color: PALETTE.grassLight },
      { height: 0.2, width: 0.03, bend: 0.05, color: PALETTE.grassDark },
    ],
    canola: [
      { height: 1.2, width: 0.05, bend: 0.2, color: PALETTE.canolaStem },
      { height: 1.0, width: 0.04, bend: 0.16, color: PALETTE.canolaFlower },
    ],
    pulses: [
      { height: 0.6, width: 0.06, bend: 0.14, color: PALETTE.pulsesPod },
      { height: 0.5, width: 0.05, bend: 0.12, color: PALETTE.pulsesStem },
    ],
  };
  const parts: THREE.BufferGeometry[] = [];
  recipes[group].forEach((recipe, index) => {
    const blade = markerBladeGeometry(recipe.height, recipe.width, recipe.color);
    blade.rotateY(index * Math.PI / 2 + 0.35);
    blade.translate(
      Math.cos(index * 1.9) * 0.08,
      0,
      Math.sin(index * 1.9) * 0.08,
    );
    parts.push(blade);
  });
  return mergeParts(parts);
}

export function buildCropModels(lowPower: boolean, includeDetailedModels = true): CropModelSet {
  const detailedBuilders: Record<CropGroup, () => THREE.BufferGeometry> = {
    cereal: () => cerealGeometry(lowPower),
    maize: () => maizeGeometry(lowPower),
    broadleaf: () => broadleafGeometry(lowPower),
    grass: () => grassGeometry(lowPower),
    tree: () => treeGeometry(lowPower),
    canola: () => canolaGeometry(lowPower),
    pulses: () => pulsesGeometry(lowPower),
  };
  const near = new Map<CropGroup, THREE.BufferGeometry>();
  const stand = new Map<CropGroup, THREE.BufferGeometry>();
  const marker = new Map<CropGroup, THREE.BufferGeometry>();
  const standHeight = new Map<CropGroup, number>();
  const materials = new Map<CropGroup, THREE.Material>();
  for (const group of Object.keys(detailedBuilders) as CropGroup[]) {
    if (includeDetailedModels) near.set(group, detailedBuilders[group]());
    // Stands are authored at the §17 fixed height presets, then normalised so
    // marker scaling can be expressed in metres.
    const geometry = normalizeHeight(standBuilder(group, lowPower), CROP_HEIGHTS_M[group]);
    const markerGeometry = normalizeHeight(markerBuilder(group, lowPower), CROP_HEIGHTS_M[group]);
    stand.set(group, geometry);
    marker.set(group, markerGeometry);
    standHeight.set(group, CROP_HEIGHTS_M[group]);
    materials.set(
      group,
      new THREE.MeshLambertMaterial({
        color: 0xffffff,
        vertexColors: true,
        flatShading: true,
        side: THREE.DoubleSide,
        dithering: true,
      }),
    );
  }
  return {
    near,
    stand,
    standHeight,
    marker,
    materials,
    dispose() {
      near.forEach((geometry) => geometry.dispose());
      stand.forEach((geometry) => geometry.dispose());
      marker.forEach((geometry) => geometry.dispose());
      materials.forEach((material) => material.dispose());
    },
  };
}
