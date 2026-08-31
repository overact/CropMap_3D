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
import { createTerrainLayer, CameraPresetManager, type TerrainLayer } from "../terrain";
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
  private lastLoadSig = -1;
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

  constructor(options: AppOptions) {
    this.container = options.container;
    this.lowPower = options.profile === "LOW_POWER";
    const invalidate = (): void => {
      this.needsRender = true;
    };
    this.crops = new CropInstanceManager({
      onVisualChange: invalidate,
      sampleTerrainHeight: (x, z) => this.terrain?.sampleHeight(x, z),
    });
    this.cropShowcase = new CropShowcase({ onVisualChange: invalidate });

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.lowPower,
      powerPreference: "high-performance",
      logarithmicDepthBuffer: true,
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.lowPower ? 1.0 : 1.5));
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
    });
    if (!active()) {
      terrain.dispose();
      return;
    }
    this.terrain = terrain;
    this.baseElevation = terrain.manifest.baseElevation;

    // 2. camera presets — initial composition puts Wagga urban lower-left
    this.presets = new CameraPresetManager(this.camera, this.controls);
    this.presets.setPreset({
      name: "crop-closeup",
      label: "Crop close-up",
      description: "Low camera across a dense mapped cereal patch; folded 3D blades remain visible.",
      targetEasting: 545825,
      targetNorthing: 6126325,
      cameraEasting: 545825,
      cameraNorthing: 6126235,
      altitude: 16,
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
    // apply the (possibly persisted) profile state once; onChange fires later
    const state = this.data.profileManager.current();
    this.lowPower = state.resolved === "LOW_POWER";
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, state.dprCap));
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
    ui.on("toggleFieldBoundaries", (on) => {
      this.data?.fieldLayer?.setVisible(on);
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
      b.addEventListener("click", () => {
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
          this.crops.setEnabled(true);
          this.data?.fieldLayer?.setVisible(false);
          this.data?.ui.panel.setLayerVisible("terrain", true);
          this.data?.ui.panel.setLayerVisible("cropClusters", true);
          this.data?.ui.panel.setLayerVisible("fieldBoundaries", false);
          this.data?.ui.setCropExaggeration(3.5);
          this.data?.ui.setCropDensity(0.7);
          this.data?.ui.setOverlayOpacity(0);
          this.crops.setPresentationScale(1.7, 0.78);
        }
        void this.presets?.applyPreset(name).then(() => {
          if (!catalogue) this.raisePresetAboveTerrain();
          if (cropCloseup) {
            const targetGround = this.scaledTerrainHeight(this.controls.target.x, this.controls.target.z);
            const cameraGround = this.scaledTerrainHeight(this.camera.position.x, this.camera.position.z);
            if (targetGround !== undefined && cameraGround !== undefined) {
              this.controls.target.y = targetGround + 2.4;
              this.camera.position.y = cameraGround + 8.5;
              this.controls.update();
            }
          }
          this.needsRender = true;
        });
        this.needsRender = true;
      });
      bar.appendChild(b);
    }
    const s = bar.style;
    s.position = "fixed";
    s.top = "12px";
    s.left = "50%";
    s.transform = "translateX(-50%)";
    s.display = "flex";
    s.gap = "6px";
    s.zIndex = "30";
    document.body.appendChild(bar);
    this.presetBar = bar;
  }

  private scaledTerrainHeight(x: number, z: number): number | undefined {
    if (!this.terrain) return undefined;
    const localY = this.terrain.sampleHeight(x, z);
    return localY === undefined ? undefined : localY * this.terrain.object.scale.y;
  }

  private raisePresetAboveTerrain(): void {
    if (!this.terrain) return;
    const scale = this.terrain.object.scale.y;
    const groundLocalY = this.terrain.sampleHeight(this.controls.target.x, this.controls.target.z);
    if (groundLocalY === undefined) return;
    const groundY = groundLocalY * scale;
    if (this.controls.target.y < groundY) {
      const delta = groundY - this.controls.target.y;
      this.controls.target.y += delta;
      this.camera.position.y += delta;
      this.controls.update();
    }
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
    this.controls.update(); // required every frame for damping to settle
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

    // async arrivals (terrain/instance tiles) must trigger a redraw in
    // render-on-demand mode, otherwise freshly loaded assets stay invisible
    if (this.lowPower) {
      const sig =
        (this.terrain ? this.terrain.backend.stats().meshes : 0) +
        this.crops.instanceCount;
      if (sig !== this.lastLoadSig) {
        this.lastLoadSig = sig;
        this.needsRender = true;
      }
    }

    if (!this.lowPower || this.needsRender || this.presets?.isAnimating) {
      // re-apply the overlay material to newly arrived terrain meshes
      if (this.overlayMaterial && this.terrain) {
        this.terrain.object.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) setTerrainSurfaceMaterial(mesh, this.overlayMaterial!);
        });
      }
      this.renderer.render(this.scene, this.camera);
      this.needsRender = false;
      this.frames++;
    }

    const now = performance.now();
    if (now - this.lastPerf >= 1000) {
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
        fps,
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
