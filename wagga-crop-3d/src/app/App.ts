/**
 * Wagga Wagga Crop 3D — integrated application (goal sections 13-20).
 *
 * Owns renderer/scene/camera/controls + the render loop, and wires:
 *   terrain (CPU worker meshes) · data/overlay/UI · camera presets ·
 *   crop instances · picking · render profiles ·
 *   perf readout · test hooks (__waggaReady/__waggaComposition/__waggaPerf).
 */
import * as THREE from "three";
import { MapControls } from "three/examples/jsm/controls/MapControls.js";
import type { RenderProfile } from "../types";
import { RenderProfileManager } from "../capabilities/RenderProfileManager";
import {
  createTerrainLayer,
  CameraPresetManager,
  DEFAULT_PRESETS,
  type TerrainLayer,
} from "../terrain";
import { createDataLayer, setOverlayBaseView, type DataLayer } from "../layers";
import { CropInstanceManager } from "../crops/CropInstanceManager";
import { CropShowcase } from "../crops/CropShowcase";
import {
  CROP_CLASS_REGISTRY,
  MAP_LAYER_GROUPS,
  type CropGroup,
} from "../crops/CropGeometryFactory";
import { ORIGIN_E, ORIGIN_N } from "../layers/aoi";

export interface AppOptions {
  container: HTMLElement;
  profile?: RenderProfile;
}

interface TestHooks {
  __waggaReady?: boolean;
  __waggaComposition?: { cityScreen: [number, number] };
  __waggaPerf?: {
    fps: number;
    drawCalls: number;
    triangles: number;
    loadedTiles: number;
    lod05Loaded: number;
  };
}

// lod05 meshes have 201*201 + 4*201 skirt vertices (meshBuilder contract)
const LOD05_VERTEX_COUNT = 201 * 201 + 4 * 201;

/** Per-class group visibility seeded from the registry defaults (single source of truth). */
function seededCropGroups(): Partial<Record<CropGroup, boolean>> {
  const groups: Partial<Record<CropGroup, boolean>> = {};
  for (const group of MAP_LAYER_GROUPS) {
    groups[group] = CROP_CLASS_REGISTRY[group].defaultEnabled;
  }
  return groups;
}

export class App {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;
  readonly controls: MapControls;

  private container: HTMLElement;
  private terrain: TerrainLayer | null = null;
  private data: DataLayer | null = null;
  private overlayMaterial: THREE.ShaderMaterial | null = null;
  private presets: CameraPresetManager | null = null;
  private readonly crops: CropInstanceManager;
  private readonly cropShowcase: CropShowcase;
  private presetBar: HTMLElement | null = null;
  private baseElevation = 0;
  private raf = 0;
  private disposed = false;
  private frames = 0;
  private lastPerf = performance.now();
  private lowPower = false;
  private needsRender = true;
  private readonly profileManager: RenderProfileManager;
  private clock = new THREE.Clock();
  private readonly terrainCameraPosition = new THREE.Vector3();
  private cropCloseupActive = false;
  private startGeneration = 0;
  private readyTimer: ReturnType<typeof setTimeout> | null = null;
  private specialPresetState: {
    terrain: boolean;
    crops: boolean;
    fields: boolean;
    overlayOpacity: number;
    cropDensity: number;
    cropExaggeration: number;
    cropControls: {
      markerDensity: number;
      markerSize: number;
      colorIntensity: number;
      groups: Partial<Record<CropGroup, boolean>>;
    };
  } | null = null;
  /**
   * Last UI-reported values for the per-class toggles and the three marker
   * sliders (CropInstanceManager exposes no getters for them). Seeded from the
   * same registry/slider defaults the UI ships with, so no initial push is
   * needed (one-way initial sync); consumed by the special-preset snapshot.
   */
  private cropControlState = {
    markerDensity: 1,
    markerSize: 1,
    colorIntensity: 1,
    groups: seededCropGroups(),
  };

  private readonly invalidate = (): void => {
    this.needsRender = true;
  };

  constructor(options: AppOptions) {
    this.container = options.container;
    // Single profile manager shared with the data layer: the persisted manual
    // override is resolved before renderer creation so antialiasing,
    // powerPreference, DPR and terrain/crop budgets all agree from frame one.
    this.profileManager = new RenderProfileManager({
      detect: () => (options.profile === "STANDARD" ? "STANDARD" : "LOW_POWER"),
    });
    const initialProfile = this.profileManager.current();
    this.lowPower = initialProfile.resolved === "LOW_POWER";
    this.crops = new CropInstanceManager({
      onVisualChange: this.invalidate,
      sampleTerrainHeight: (x, z) => this.terrain?.sampleHeight(x, z),
    });
    this.cropShowcase = new CropShowcase({ onVisualChange: this.invalidate });

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.lowPower,
      powerPreference: this.lowPower ? "low-power" : "high-performance",
      logarithmicDepthBuffer: true,
    });
    this.renderer.setPixelRatio(
      Math.min(window.devicePixelRatio || 1, initialProfile.dprCap),
    );
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.renderer.domElement.style.display = "block";
    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0x9db8c9);
    // no fog: it obscured the far side of the (flat) AOI

    this.camera = new THREE.PerspectiveCamera(
      55,
      this.container.clientWidth / Math.max(1, this.container.clientHeight),
      2,
      60000,
    );

    const hemi = new THREE.HemisphereLight(0xdfeaf2, 0x5a5142, 0.9);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff3e0, 1.3);
    sun.position.set(-6000, 9000, 7000);
    this.scene.add(sun);

    this.controls = new MapControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    // user preference: LEFT = rotate, RIGHT = pan, MIDDLE = dolly
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.DOLLY,
      RIGHT: THREE.MOUSE.PAN,
    };
    this.controls.maxPolarAngle = Math.PI / 2.08;
    this.controls.minDistance = 25;
    this.controls.maxDistance = 38000;
    this.controls.screenSpacePanning = false;
    this.controls.addEventListener("change", () => {
      this.needsRender = true;
    });

    this.scene.add(this.crops.root);
    this.scene.add(this.cropShowcase.root);

    window.addEventListener("resize", this.onResize);
  }

  async start(): Promise<void> {
    const generation = ++this.startGeneration;
    const active = (): boolean => !this.disposed && generation === this.startGeneration;
    // 1. terrain (manifest carries baseElevation for every other layer)
    const terrain = await createTerrainLayer(this.scene, "./data/wagga-2021/terrain/terrain_manifest.json", {
      lowPower: this.lowPower,
      onLoadError: (e) => console.error("[terrain]", e),
      onMeshCreated: (mesh) => {
        if (this.overlayMaterial) setTerrainSurfaceMaterial(mesh, this.overlayMaterial);
        this.invalidate();
      },
    });
    if (!active()) {
      terrain.dispose();
      return;
    }
    this.terrain = terrain;
    this.baseElevation = terrain.manifest.baseElevation;

    // 2. camera presets — initial composition puts Wagga urban lower-left
    this.presets = new CameraPresetManager(
      this.camera,
      this.controls,
      DEFAULT_PRESETS,
      { groundAt: (x, z) => this.scaledTerrainHeight(x, z) },
    );
    this.presets.setPreset({
      name: "crop-closeup",
      label: "Crop close-up",
      description: "Raised oblique view across a dense mapped crop patch; folded 3D blades remain visible.",
      targetEasting: 546175,
      targetNorthing: 6127750,
      cameraEasting: 546175,
      cameraNorthing: 6127630,
      altitude: 60,
      cameraAboveGround: 60,
      targetAboveGround: 2.5,
    });
    this.presets.setPreset({
      name: "crop-model-catalogue",
      label: "Stylised crop catalogue",
      description: "Non-geospatial comparison of the bundled original crop symbols.",
      targetEasting: 546000,
      targetNorthing: 6127000,
      cameraEasting: 546000,
      cameraNorthing: 6126980,
      altitude: 8,
    });
    // Amendment 2025-08: the default camera is the full-map regional overview
    // (Wagga urban lower-left, farmland centre) with the sketch patch layer on.
    await this.presets.applyPreset("regional-overview", { immediate: true });
    if (!active()) return;

    // 3. data / overlay / UI stack
    this.data = createDataLayer({
      container: this.container,
      scene: this.scene,
      camera: this.camera,
      renderer: this.renderer,
      domElement: this.renderer.domElement,
      terrainGroup: this.terrain.object,
      baseElevation: this.baseElevation,
      sampleHeight: (easting, northing) => {
        const h = this.terrain?.sampleHeight(easting - ORIGIN_E, -(northing - ORIGIN_N));
        return h === undefined ? null : h + this.baseElevation;
      },
      profileManager: this.profileManager,
      onVisualChange: this.invalidate,
      initial: {
        baseView: "rgb",
        view: "display",
        terrainScale: 8,
        cropExaggeration: 3,
        // Classification masks visible by default at 40% (user request); crop
        // instances default OFF — the far clump layer is opt-in.
        overlayOpacity: 0.4,
        cropDensity: 1,
        layers: { terrain: true, cropClusters: false, fieldBoundaries: false },
      },
    });
    if (!active()) {
      this.data.dispose();
      this.data = null;
      return;
    }
    // Apply initial layer state explicitly: sparse enlarged crop markers are
    // Amendment 2025-08: the default view is the full-map regional overview
    // with the sketch crop-patch layer ON (primary representation); instance
    // clusters stay on as close-range detail; field boundaries remain off.
    this.data.fieldLayer?.setVisible(false);
    this.crops.setEnabled(false);
    // apply initial slider values that managers don't know about yet
    this.crops.setExaggeration(3);
    this.terrain.object.scale.y = 8;
    this.crops.setTerrainScale(8);
    this.data.fieldLayer?.setVerticalScale?.(8);
    this.data.boundaryHighlight?.setVerticalScale(8);
    this.crops.setLowPower(this.lowPower);
    void this.data.overlayMaterial.then((material) => {
      if (!active()) {
        material.dispose();
        return;
      }
      this.overlayMaterial = material;
      const apply = (): void => {
        this.terrain?.object.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) setTerrainSurfaceMaterial(mesh, material);
        });
        this.invalidate();
      };
      apply();
    });

    // 4. crop layers (optional — must never block the base app)
    void this.crops
      .load("./data/wagga-2021/instances", this.lowPower)
      .catch((e) => {
        if (active()) console.warn("[instances]", e);
      });

    // 5. UI events
    const ui = this.data.ui;
    ui.on("baseView", (v) => {
      if (this.overlayMaterial) setOverlayBaseView(this.overlayMaterial, v);
    });
    ui.on("terrainScale", (s) => {
      const previous = this.terrain?.object.scale.y || 8;
      if (this.terrain) this.terrain.object.scale.y = s;
      // Preserve the camera's height above the vertically exaggerated terrain
      // when the slider changes, otherwise high values can move the surface
      // through the camera and make the scene appear blank.
      const groundLocalY = this.terrain?.sampleHeight(this.camera.position.x, this.camera.position.z);
      if (groundLocalY !== undefined) {
        const oldGroundY = groundLocalY * previous;
        const newGroundY = groundLocalY * s;
        this.camera.position.y += newGroundY - oldGroundY;
        this.controls.target.y += newGroundY - oldGroundY;
      }
      this.crops.setTerrainScale(s);
      this.data?.fieldLayer?.setVerticalScale?.(s);
      this.data?.boundaryHighlight?.setVerticalScale(s);
      this.needsRender = true;
    });
    ui.on("cropExaggeration", (x) => {
      this.crops.setExaggeration(x);
      this.needsRender = true;
    });
    ui.on("cropDensity", (d) => this.crops.setDensity(d));
    // Per-class toggles + far-marker sliders. Initial values are NOT pushed:
    // CropInstanceManager initialises from the registry defaults and the panel
    // checkboxes/sliders ship with matching defaults (one-way initial sync).
    ui.on("toggleCropGroup", ({ group, enabled }) => {
      this.cropControlState.groups[group] = enabled;
      this.crops.setGroupEnabled(group, enabled);
    });
    ui.on("cropMarkerDensity", (v) => {
      this.cropControlState.markerDensity = v;
      this.crops.setMarkerDensity(v);
    });
    ui.on("cropMarkerSize", (v) => {
      this.cropControlState.markerSize = v;
      this.crops.setMarkerSize(v);
    });
    ui.on("cropColorIntensity", (v) => {
      this.cropControlState.colorIntensity = v;
      this.crops.setColorIntensity(v);
    });
    ui.on("toggleTerrain", (on) => {
      if (this.terrain) this.terrain.object.visible = on;
      this.needsRender = true;
    });
    ui.on("toggleCropClusters", (on) => {
      if (!on) this.cropCloseupActive = false;
      this.crops.setEnabled(on);
      this.needsRender = true;
    });
    // Field geometry/attributes are lazy-loaded by the data layer on toggle.
    ui.on("toggleFieldBoundaries", () => {
      this.needsRender = true;
    });

    // 6. render profile transitions
    this.data.profileManager.onChange((state) => {
      const lp = state.resolved === "LOW_POWER";
      this.lowPower = lp;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, state.dprCap));
      this.crops.setLowPower(lp);
      this.cropShowcase.setLowPower(lp);
      this.needsRender = true;
    });

    this.mountPresetButtons();

    this.clock.start();
    this.loop();

    // 7. ready hook once the initial overview batch had a chance to arrive
    this.readyTimer = setTimeout(() => {
      if (!active()) return;
      const hooks = window as unknown as TestHooks;
      hooks.__waggaReady = true;
      hooks.__waggaComposition = { cityScreen: this.cityScreenPosition() };
      this.readyTimer = null;
    }, 4000);

    // debug/testing hooks (also used by the Playwright suite)
    (window as unknown as Record<string, unknown>).__waggaDebug = {
      controls: this.controls,
      camera: this.camera,
      scene: this.scene,
      app: this,
    };
  }

  /** Project the Wagga urban centroid (SW of the AOI) into screen space [0..1],
   * with y measured from the TOP of the screen (Playwright convention). */
  private cityScreenPosition(): [number, number] {
    const v = new THREE.Vector3(525000 - ORIGIN_E, 60, -(6103500 - ORIGIN_N));
    v.project(this.camera);
    return [(v.x + 1) / 2, (1 - v.y) / 2];
  }

  private captureSpecialPresetState(): void {
    if (this.specialPresetState || !this.data) return;
    this.specialPresetState = {
      terrain: this.terrain?.object.visible ?? true,
      crops: this.crops.isEnabled,
      fields: this.data.fieldLayer?.isVisible() ?? false,
      overlayOpacity: this.data.classification.getOverlayState().overlayOpacity,
      cropDensity: this.crops.densityValue,
      cropExaggeration: this.crops.exaggerationValue,
      cropControls: {
        markerDensity: this.cropControlState.markerDensity,
        markerSize: this.cropControlState.markerSize,
        colorIntensity: this.cropControlState.colorIntensity,
        groups: { ...this.cropControlState.groups },
      },
    };
  }

  private restoreSpecialPresetState(): void {
    const state = this.specialPresetState;
    if (!state || !this.data) return;
    if (this.terrain) this.terrain.object.visible = state.terrain;
    this.crops.setEnabled(state.crops);
    this.data.fieldLayer?.setVisible(state.fields);
    this.data.ui.panel.setLayerVisible("terrain", state.terrain);
    this.data.ui.panel.setLayerVisible("cropClusters", state.crops);
    this.data.ui.panel.setLayerVisible("fieldBoundaries", state.fields);
    this.data.ui.setOverlayOpacity(state.overlayOpacity);
    this.data.ui.setCropDensity(state.cropDensity);
    this.data.ui.setCropExaggeration(state.cropExaggeration);
    // Restore the per-class toggles + marker sliders through the UI setters so
    // panel and manager stay in sync (these controls are not preset-mutated
    // today, but the snapshot keeps them consistent if that changes).
    const controls = state.cropControls;
    this.data.ui.setCropMarkerDensity(controls.markerDensity);
    this.data.ui.setCropMarkerSize(controls.markerSize);
    this.data.ui.setCropColorIntensity(controls.colorIntensity);
    for (const group of MAP_LAYER_GROUPS) {
      this.data.ui.setCropGroupEnabled(
        group,
        controls.groups[group] ?? CROP_CLASS_REGISTRY[group].defaultEnabled,
      );
    }
    this.crops.setPresentationScale(1, 1);
    this.specialPresetState = null;
  }

  private mountPresetButtons(): void {
    const bar = document.createElement("div");
    bar.className = "wc-preset-bar";
    const presets: Array<[string, string, string]> = [
      ["preset-overview", "regional-overview", "Overview"],
      ["preset-city", "city-farmland", "City\u2013farmland"],
      ["preset-cropdiversity", "crop-diversity", "Crop focus"],
      ["preset-field", "field-level", "Field view"],
      ["preset-closeup", "crop-closeup", "Crop close-up"],
      ["preset-models", "crop-model-catalogue", "Crop models"],
      ["preset-qa", "top-down-qa", "Top-down QA"],
    ];
    for (const [testid, name, label] of presets) {
      const b = document.createElement("button");
      b.className = "wc-btn";
      b.dataset.testid = testid;
      b.textContent = label;
      b.setAttribute("aria-pressed", "false");
      b.addEventListener("click", () => {
        for (const sibling of bar.querySelectorAll("button")) {
          sibling.setAttribute("aria-pressed", sibling === b ? "true" : "false");
        }
        const catalogue = name === "crop-model-catalogue";
        const cropCloseup = name === "crop-closeup";
        const special = catalogue || cropCloseup;
        if (special) this.captureSpecialPresetState();
        else this.restoreSpecialPresetState();
        this.cropCloseupActive = cropCloseup;
        this.cropShowcase.setEnabled(catalogue);
        if (catalogue) {
          if (this.terrain) this.terrain.object.visible = false;
          this.crops.setEnabled(false);
          this.data?.fieldLayer?.setVisible(false);
          this.data?.ui.panel.setLayerVisible("terrain", false);
          this.data?.ui.panel.setLayerVisible("cropClusters", false);
          this.data?.ui.panel.setLayerVisible("fieldBoundaries", false);
        } else if (cropCloseup) {
          if (this.terrain) this.terrain.object.visible = true;
          this.data?.fieldLayer?.setVisible(false);
          this.data?.ui.panel.setLayerVisible("terrain", true);
          this.data?.ui.panel.setLayerVisible("fieldBoundaries", false);
          this.data?.ui.setCropExaggeration(3.5);
          this.data?.ui.setCropDensity(0.7);
          this.data?.ui.setOverlayOpacity(0);
          this.crops.setPresentationScale(1.7, 0.78);
        }
        void this.presets?.applyPreset(name).then(() => {
          if (!catalogue) this.raisePresetAboveTerrain();
          if (cropCloseup && this.cropCloseupActive) {
            // Enable after the camera settles so the lazy loader sees the
            // close-up window and fetches only its local tiles.
            if (!this.crops.isEnabled) this.crops.setEnabled(true);
            this.data?.ui.panel.setLayerVisible("cropClusters", true);
          }
          this.needsRender = true;
        });
        this.needsRender = true;
      });
      bar.appendChild(b);
    }
    document.body.appendChild(bar);
    this.presetBar = bar;
  }

  private scaledTerrainHeight(x: number, z: number): number | undefined {
    if (!this.terrain || !this.terrain.object.visible) return undefined;
    const localY = this.terrain.sampleHeight(x, z);
    return localY === undefined ? undefined : localY * this.terrain.object.scale.y;
  }

  private raisePresetAboveTerrain(): void {
    if (this.ensureCameraClearance()) {
      this.camera.lookAt(this.controls.target);
    }
  }

  /**
   * Keeps the camera and look-at target above the vertically exaggerated
   * terrain and clears ridges along the view ray. Presets are authored with
   * physical altitudes; at 8× vertical scale (and 15× slider max) the raw
   * pose can otherwise sit below the surface, especially for the low-level
   * field preset and crop close-up. Called every rendered frame so preset
   * transitions and terrain-scale changes stay safe too.
   */
  private ensureCameraClearance(): boolean {
    if (!this.terrain || !this.terrain.object.visible) return false;
    const scale = this.terrain.object.scale.y;
    const groundAt = (x: number, z: number): number | undefined => {
      const h = this.terrain?.sampleHeight(x, z);
      return h === undefined ? undefined : h * scale;
    };
    const cam = this.camera.position;
    const target = this.controls.target;
    let changed = false;

    const targetGround = groundAt(target.x, target.z);
    if (targetGround !== undefined && target.y < targetGround + 1.5 - 0.05) {
      target.y = targetGround + 1.5;
      changed = true;
    }
    const camGround = groundAt(cam.x, cam.z);
    if (camGround !== undefined && cam.y < camGround + 8.5 - 0.05) {
      cam.y = camGround + 8.5;
      changed = true;
    }

    // Sample the sight line so the camera cannot look through a ridge.
    let lift = 0;
    const samples = 12;
    for (let i = 1; i <= samples; i += 1) {
      const t = i / samples;
      if (t >= 1) break;
      const x = cam.x + (target.x - cam.x) * t;
      const z = cam.z + (target.z - cam.z) * t;
      const ground = groundAt(x, z);
      if (ground === undefined) continue;
      const rayY = cam.y + (target.y - cam.y) * t;
      const need = ground + 1.5 - rayY;
      if (need > 0.05) {
        lift = Math.max(lift, need / (1 - t));
      }
    }
    if (lift > 0) {
      cam.y += lift;
      changed = true;
    }
    return changed;
  }

  private countLod05(): number {
    if (!this.terrain) return 0;
    let n = 0;
    this.terrain.object.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh) {
        const pos = mesh.geometry.getAttribute("position");
        if (pos && pos.count === LOD05_VERTEX_COUNT) n++;
      }
    });
    return n;
  }

  private loop = (): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.1, this.clock.getDelta());

    this.presets?.update(dt);
    // Damping advances over several frames; the controls 'change' listener
    // sets needsRender when the camera actually moved (MapControls.update()
    // can return true every call, so its return value is not a change signal).
    this.controls.update();
    // Run every frame (cheap: ~14 height samples) so damping, terrain LOD
    // swaps and async arrivals can never leave the pose below the surface.
    if (this.ensureCameraClearance()) {
      // Re-aim without calling controls.update() again: during damping that
      // would re-apply the remaining pan offset and push the target back
      // below the surface for the frame.
      this.camera.lookAt(this.controls.target);
      this.needsRender = true;
    }

    // Render on demand for every profile: camera changes, async arrivals,
    // UI/material changes and preset animations all call invalidate().
    if (this.needsRender || this.presets?.isAnimating()) {
      this.terrainCameraPosition.set(
        this.camera.position.x,
        this.camera.position.y / (this.terrain?.object.scale.y || 1),
        this.camera.position.z,
      );
      this.terrain?.update(
        { position: this.terrainCameraPosition },
        this.lowPower || this.cropCloseupActive ? "LOW_POWER" : "STANDARD",
      );
      void this.crops.update(this.camera, this.controls.target);
      this.renderer.render(this.scene, this.camera);
      this.needsRender = false;
      this.frames++;
    }

    const now = performance.now();
    if (now - this.lastPerf >= 1000) {
      const renderedFrames = this.frames;
      const fps = Math.round((this.frames * 1000) / (now - this.lastPerf));
      this.frames = 0;
      this.lastPerf = now;
      const stats = this.terrain?.backend.stats();
      const loadedTiles = stats ? stats.meshes : 0;
      const lod05Loaded = this.countLod05();
      const hooks = window as unknown as TestHooks;
      hooks.__waggaPerf = {
        fps,
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        loadedTiles,
        lod05Loaded,
      };
      this.data?.ui.setPerformance({
        // Render-on-demand means idle seconds render 0 frames; show "—"
        // rather than a misleading 0 fps while nothing is moving.
        fps: renderedFrames > 0 ? fps : Number.NaN,
        drawCalls: this.renderer.info.render.calls,
        triangles: this.renderer.info.render.triangles,
        loadedTiles,
      });
    }
  };

  private onResize = (): void => {
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.needsRender = true;
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.startGeneration++;
    if (this.readyTimer !== null) {
      clearTimeout(this.readyTimer);
      this.readyTimer = null;
    }
    cancelAnimationFrame(this.raf);
    window.removeEventListener("resize", this.onResize);
    this.crops.dispose();
    this.cropShowcase.dispose();
    this.presetBar?.remove();
    this.presetBar = null;
    this.data?.dispose();
    this.terrain?.dispose();
    this.controls.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

function setTerrainSurfaceMaterial(mesh: THREE.Mesh, surface: THREE.Material): void {
  if (Array.isArray(mesh.material)) {
    // Slot 0 = tile surface, slot 1 = the edge skirt (TerrainTileManager).
    // The skirt wears the same classification material so the walls show the
    // stretched edge texture instead of a flat dark colour (task 8: enabling
    // the skirts plugs the see-through-the-underside sightlines without
    // recreating the historic "black tile walls").
    if (mesh.material[0] !== surface) mesh.material[0] = surface;
    if (mesh.material[1] !== surface) mesh.material[1] = surface;
  } else if (mesh.material !== surface) {
    mesh.material = surface;
  }
}
