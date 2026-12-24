import * as THREE from 'three';
import {
  BloomEffect,
  Effect,
  EffectComposer,
  EffectPass,
  RenderPass,
  VignetteEffect,
} from 'postprocessing';
import type { QualityProfile } from '../core/quality';
import { END_GRADE, POST } from '../game/config';

export interface PostStack {
  readonly composer: EffectComposer;
  setSize(width: number, height: number): void;
  /** Sets bloom strength. A no-op on tiers without bloom. */
  setBloomIntensity(intensity: number): void;
  /** Scales the whole frame's brightness (1 is as rendered). */
  setExposure(exposure: number): void;
  /** Game Over's look: 0 none, 1 drained of colour and grainy (END_GRADE). `time` moves the grain. */
  setGrade(amount: number, time: number): void;
  /** Samples for multisample antialiasing on the scene render (0 off), for testing its cost. */
  setMultisampling(samples: number): void;
  /** Turns the ground fog and wall mist pass on or off, for testing its cost. */
  setSceneEffectsEnabled(on: boolean): void;
  /**
   * Adds an effect in a pass of its own, over the scene effects and under bloom. It is off, and costs
   * nothing, until the returned function turns it on.
   */
  addEffect(effect: Effect): (on: boolean) => void;
  render(): void;
  dispose(): void;
}

/**
 * Exposure and grade: multiplies the frame's colour, and drains it for Game Over. The composer's last pass does not run three.js tone
 * mapping, so the renderer's own exposure setting would have no effect here.
 */
class ExposureEffect extends Effect {
  constructor(exposure = 1) {
    super(
      'ExposureEffect',
      /* glsl */ `uniform float exposure;
uniform float drain;
uniform float grain;
uniform float grainTime;
float grainAt(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233)) + grainTime * 37.7) * 43758.5453);
}
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  vec3 colour = inputColor.rgb * exposure;
  if (drain > 0.0) {
    colour = mix(colour, vec3(dot(colour, vec3(0.2126, 0.7152, 0.0722))), drain);
    colour *= 1.0 + (grainAt(floor(uv * resolution)) - 0.5) * grain * 14.0;
  }
  outputColor = vec4(colour, inputColor.a);
}`,
      {
        uniforms: new Map([
          ['exposure', new THREE.Uniform(exposure)],
          ['drain', new THREE.Uniform(0)],
          ['grain', new THREE.Uniform(0)],
          ['grainTime', new THREE.Uniform(0)],
        ]),
      },
    );
  }

  setGrade(amount: number, time: number): void {
    const set = (name: string, value: number): void => {
      const uniform = this.uniforms.get(name);
      if (uniform) uniform.value = value;
    };
    set('drain', END_GRADE.drain * amount);
    set('grain', END_GRADE.grain * amount);
    set('grainTime', time % 10);
  }

  set exposure(value: number) {
    const uniform = this.uniforms.get('exposure');
    if (uniform) uniform.value = Math.max(0, value);
  }
}

/** Scene render, then bloom (medium and high only), exposure, then vignette. */
export function createPostStack(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  profile: QualityProfile,
  sceneEffects: readonly Effect[] = [],
): PostStack {
  const composer = new EffectComposer(renderer, { multisampling: 4 });
  composer.addPass(new RenderPass(scene, camera));
  // Scene effects (ground fog) run first, so bloom and vignette apply on top of them.
  const scenePass = sceneEffects.length > 0 ? new EffectPass(camera, ...sceneEffects) : null;
  if (scenePass) composer.addPass(scenePass);

  const vignette = new VignetteEffect({
    darkness: POST.vignetteDarkness,
    offset: POST.vignetteOffset,
  });
  const effects: Effect[] = [];
  const exposure = new ExposureEffect();
  let bloom: BloomEffect | null = null;
  if (profile.bloom) {
    bloom = new BloomEffect({
      intensity: POST.bloomIntensity,
      luminanceThreshold: POST.bloomThreshold,
      luminanceSmoothing: POST.bloomSmoothing,
      mipmapBlur: true,
    });
    effects.push(bloom);
  }
  effects.push(exposure, vignette);
  composer.addPass(new EffectPass(camera, ...effects));

  return {
    composer,
    setSize(width, height) {
      composer.setSize(width, height);
    },
    setBloomIntensity(intensity) {
      if (bloom !== null) bloom.intensity = intensity;
    },
    setExposure(value) {
      exposure.exposure = value;
    },
    setGrade(amount, time) {
      exposure.setGrade(amount, time);
    },
    setMultisampling(samples) {
      composer.multisampling = samples;
    },
    setSceneEffectsEnabled(on) {
      if (scenePass) scenePass.enabled = on;
    },
    addEffect(effect) {
      const pass = new EffectPass(camera, effect);
      pass.enabled = false;
      composer.addPass(pass, composer.passes.length - 1);
      return (on) => {
        pass.enabled = on;
      };
    },
    render() {
      composer.render();
    },
    dispose() {
      composer.dispose();
    },
  };
}
