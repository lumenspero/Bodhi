import * as THREE from 'three';
import type { Effect } from 'postprocessing';
import type { QualityProfile } from '../core/quality';
import { createRenderer } from '../core/renderer';
import { effectivePixelRatio } from '../core/quality';
import { createLightRig, type LightRig } from '../fx/lighting';
import { createPostStack, type PostStack } from '../fx/post';
import { CAMERA, FOG, POST, SHADOW_SIZE } from './config';
import { createGroundFog, type GroundFog } from '../fx/ground-fog';
import { SpectralTrailEffect } from '../fx/spectral-trail';
import { applyRoomTextures, createFog, createRoom } from './room';

/**
 * Layers for Branch's steam. The debug page draws that steam with no bloom, so the game draws it
 * after the post stack too: first the occluders (Branch and its kit) into depth only, so the body
 * still hides steam behind it, then the steam itself. The main pass never sees the steam layer.
 */
export const STEAM_LAYER = 5;
export const OCCLUDER_LAYER = 6;

/** The 3D stage: renderer, room, lights, fog, camera and post stack. */
export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly lights: LightRig;
  readonly fog: THREE.FogExp2;
  readonly groundFog: GroundFog;
  /** The after-image Bodhi's arms leave. */
  readonly trail: SpectralTrailEffect;
  /** Settles once the room's textures are on (or found missing: the room then stays plain). */
  readonly roomReady: Promise<void>;
  private readonly post: PostStack;
  private readonly depthOnly = new THREE.MeshBasicMaterial({ colorWrite: false });

  /** The tier's pixel ratio, before the resolution scale. */
  private readonly basePixelRatio: number;
  private resolutionScale = 1;
  /** When true, the main loop's dynamic resolution sets the scale; the debug panel can fix it. */
  autoResolution = true;
  /** Whether Branch's steam is drawn: off while he is out of the scene (the main menu). */
  steamVisible = false;
  private size = { width: 1, height: 1 };

  constructor(canvas: HTMLCanvasElement, profile: QualityProfile) {
    this.renderer = createRenderer(canvas, profile);
    this.basePixelRatio = effectivePixelRatio(window.devicePixelRatio, profile);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(FOG.colour);
    this.fog = createFog(FOG.colour, FOG.density);
    this.scene.fog = this.fog;
    const room = createRoom();
    this.scene.add(room);
    this.roomReady = applyRoomTextures(room, this.renderer);
    this.lights = createLightRig(SHADOW_SIZE[profile.tier]);
    this.scene.add(this.lights.group);

    this.camera = new THREE.PerspectiveCamera(CAMERA.fov, 1, 0.1, 100);
    this.camera.position.set(...CAMERA.start);
    this.camera.lookAt(...CAMERA.debugTarget);

    this.groundFog = createGroundFog(this.camera);
    this.trail = new SpectralTrailEffect(this.scene, this.camera);
    this.post = createPostStack(this.renderer, this.scene, this.camera, profile, [
      this.groundFog.effect,
      this.trail,
    ]);
    this.setExposure(POST.exposure);
  }

  /** The render resolution as a share of the tier's (dynamic resolution), 0 to 1. */
  get renderScale(): number {
    return this.resolutionScale;
  }

  /** Renders at `scale` of the tier's resolution; the canvas stays the same size on screen. */
  setResolutionScale(scale: number): void {
    const next = Math.min(1, Math.max(0.25, scale));
    if (next === this.resolutionScale) return;
    this.resolutionScale = next;
    this.renderer.setPixelRatio(this.basePixelRatio * next);
    this.resize(this.size.width, this.size.height);
  }

  resize(width: number, height: number): void {
    this.size = { width, height };
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
    this.post.setSize(width, height);
  }

  setBloomIntensity(intensity: number): void {
    this.post.setBloomIntensity(intensity);
  }

  /** Overall brightness. The steam drawn after the post stack follows the renderer's exposure. */
  setExposure(exposure: number): void {
    this.post.setExposure(exposure);
    this.renderer.toneMappingExposure = exposure;
  }

  /** Game Over's drained look, 0 to 1. */
  setGrade(amount: number, time: number): void {
    this.post.setGrade(amount, time);
  }

  /** Antialiasing samples (0 off) and the fog pass, for the debug panel's cost tests. */
  setMultisampling(samples: number): void {
    this.post.setMultisampling(samples);
  }

  setSceneEffectsEnabled(on: boolean): void {
    this.post.setSceneEffectsEnabled(on);
  }

  /** Adds a full-screen effect, off until the returned function turns it on. */
  addEffect(effect: Effect): (on: boolean) => void {
    return this.post.addEffect(effect);
  }

  /** The room's meshes, for the debug panel's texture tests. */
  get room(): THREE.Object3D {
    return this.scene;
  }

  render(): void {
    this.post.render();
    this.renderSteam();
  }

  /**
   * Draws a frame with everything in the scene, in view or not. Shaders compile and textures upload
   * when something is first drawn, so this does it all at once, behind the loading screen.
   */
  renderAll(): void {
    const culled: THREE.Object3D[] = [];
    this.scene.traverse((obj) => {
      if (!obj.frustumCulled) return;
      obj.frustumCulled = false;
      culled.push(obj);
    });
    this.render();
    for (const obj of culled) obj.frustumCulled = true;
  }

  /** Branch's steam, drawn over the finished frame like the debug page: no bloom, no vignette. */
  private renderSteam(): void {
    if (!this.steamVisible) return;
    const { renderer, scene, camera } = this;
    const { autoClear } = renderer;
    const shadows = renderer.shadowMap.autoUpdate;
    const { background } = scene;
    const mask = camera.layers.mask;
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;
    scene.background = null;
    renderer.setRenderTarget(null);
    renderer.clearDepth();
    camera.layers.set(OCCLUDER_LAYER);
    scene.overrideMaterial = this.depthOnly;
    renderer.render(scene, camera);
    scene.overrideMaterial = null;
    camera.layers.set(STEAM_LAYER);
    renderer.render(scene, camera);
    camera.layers.mask = mask;
    scene.background = background;
    renderer.shadowMap.autoUpdate = shadows;
    renderer.autoClear = autoClear;
  }

  dispose(): void {
    this.depthOnly.dispose();
    this.groundFog.dispose();
    this.trail.dispose();
    this.post.dispose();
    this.renderer.dispose();
  }
}
