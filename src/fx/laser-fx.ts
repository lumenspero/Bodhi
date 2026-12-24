/**
 * The laser's effects (M3.2): the charge glow and sparks on the fingertip, the beam, and the impact.
 * Bodhi's colours (§5): eye orange #ff5a1f, deep red glow #6b0f14, white-hot cores. Everything is
 * additive and unlit, so bloom (in the game) carries it.
 *
 * Sizes are in metres; `unitsPerMetre` scales them to the scene (1 in the game, 1 / the figure's game
 * scale in the dev viewer).
 */
import * as THREE from 'three';
import type { BodhiLaser } from '../actors/bodhi-laser';

export const LASER_FX = {
  /** Charge glow radius (m), from the start of the charge to its end. */
  glowFrom: 0.5,
  glowTo: 1.1,
  /** Pulse rate (Hz) from the start of the charge to its end ("quickly pulsing"). */
  pulseFrom: 3,
  pulseTo: 11,
  /** Beam: white-hot core radius and the orange sheath around it (m). */
  core: 0.12,
  sheath: 0.4,
  /** Sparks a second: charging (at the end), recoiling, firing (at the tip and at the impact). */
  sparksCharge: 70,
  sparksRecoil: 140,
  sparksFire: 220,
  sparkSize: 0.16,
  sparkSpeed: 5,
  sparkLife: 0.45,
  colour: 0xff5a1f,
  hot: 0xffd9a0,
};

const MAX_SPARKS = 600;

function glowTexture(): THREE.Texture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  if (g) {
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, 'rgba(255,255,255,1)');
    grad.addColorStop(0.18, 'rgba(255,230,190,0.95)');
    grad.addColorStop(0.45, 'rgba(255,110,40,0.45)');
    grad.addColorStop(1, 'rgba(255,60,20,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const BEAM_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormalV = normalize(normalMatrix * normal);
  vViewDir = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const BEAM_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uOpacity;
uniform float uLength;
uniform float uHot;
varying vec2 vUv;
varying vec3 vNormalV;
varying vec3 vViewDir;
void main() {
  // Bright where the surface faces the camera (the middle of the beam), soft at its silhouette.
  float facing = clamp(abs(dot(vNormalV, vViewDir)), 0.0, 1.0);
  float body = pow(facing, mix(1.5, 0.6, uHot));
  // Bands running down the beam, and a fast flicker.
  float along = vUv.y * uLength;
  float bands = 0.75 + 0.25 * sin(along * 9.0 - uTime * 40.0) * sin(along * 3.1 - uTime * 17.0);
  float flicker = 0.85 + 0.15 * sin(uTime * 63.0) * sin(uTime * 23.0 + 1.3);
  vec3 col = mix(uColor, vec3(1.0, 0.93, 0.8), uHot * body);
  gl_FragColor = vec4(col * body * bands * flicker * uOpacity, 1.0);
}`;

interface Spark {
  p: THREE.Vector3;
  v: THREE.Vector3;
  age: number;
  life: number;
}

/** The charge glow, sparks and beam for one `BodhiLaser`. Add `group` to the scene. */
export class LaserFx {
  readonly group = new THREE.Group();
  private readonly glow: THREE.Sprite;
  private readonly core: THREE.Sprite;
  private readonly impact: THREE.Sprite;
  private readonly beamCore: THREE.Mesh;
  private readonly beamSheath: THREE.Mesh;
  private readonly coreMat: THREE.ShaderMaterial;
  private readonly sheathMat: THREE.ShaderMaterial;
  private readonly sparks: Spark[] = [];
  private readonly points: THREE.Points;
  private readonly positions: Float32Array;
  private readonly alphas: Float32Array;
  private phase = 0;
  private time = 0;
  private emitTip = 0;
  private emitHit = 0;
  private readonly tmp = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);

  constructor(private readonly unitsPerMetre = 1) {
    const tex = glowTexture();
    const spriteMat = (colour: number, opacity: number): THREE.SpriteMaterial =>
      new THREE.SpriteMaterial({
        map: tex,
        color: colour,
        transparent: true,
        opacity,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
    this.glow = new THREE.Sprite(spriteMat(LASER_FX.colour, 0.9));
    this.core = new THREE.Sprite(spriteMat(0xffffff, 1));
    this.impact = new THREE.Sprite(spriteMat(LASER_FX.colour, 1));
    for (const s of [this.glow, this.core, this.impact]) {
      s.visible = false;
      s.renderOrder = 10;
      this.group.add(s);
    }
    // Unit cylinders along +Y from 0 to 1, scaled per frame from the tip to the end.
    const geo = new THREE.CylinderGeometry(1, 1, 1, 20, 1, true);
    geo.translate(0, 0.5, 0);
    const beamMat = (colour: number, hot: number, opacity: number): THREE.ShaderMaterial =>
      new THREE.ShaderMaterial({
        vertexShader: BEAM_VERT,
        fragmentShader: BEAM_FRAG,
        uniforms: {
          uColor: { value: new THREE.Color(colour) },
          uTime: { value: 0 },
          uOpacity: { value: opacity },
          uLength: { value: 1 },
          uHot: { value: hot },
        },
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    this.coreMat = beamMat(LASER_FX.hot, 1, 1);
    this.sheathMat = beamMat(LASER_FX.colour, 0, 0.7);
    this.beamCore = new THREE.Mesh(geo, this.coreMat);
    this.beamSheath = new THREE.Mesh(geo, this.sheathMat);
    for (const m of [this.beamCore, this.beamSheath]) {
      m.visible = false;
      m.frustumCulled = false;
      m.renderOrder = 9;
      this.group.add(m);
    }
    this.positions = new Float32Array(MAX_SPARKS * 3);
    this.alphas = new Float32Array(MAX_SPARKS);
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    pg.setAttribute('alpha', new THREE.BufferAttribute(this.alphas, 1));
    const pm = new THREE.ShaderMaterial({
      uniforms: {
        uSize: { value: LASER_FX.sparkSize * unitsPerMetre },
        uColor: { value: new THREE.Color(LASER_FX.hot) },
      },
      vertexShader: /* glsl */ `
        attribute float alpha;
        uniform float uSize;
        varying float vA;
        void main() {
          vA = alpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = uSize * 900.0 / max(0.001, -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vA;
        void main() {
          vec2 d = gl_PointCoord - 0.5;
          float r = 1.0 - smoothstep(0.0, 0.5, length(d));
          vec3 c = mix(vec3(1.0, 0.35, 0.08), uColor, vA);
          gl_FragColor = vec4(c * r * vA, 1.0);
        }`,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.points = new THREE.Points(pg, pm);
    this.points.frustumCulled = false;
    this.points.renderOrder = 11;
    this.group.add(this.points);
  }

  private spawn(at: THREE.Vector3, speed: number, upward: number): void {
    if (this.sparks.length >= MAX_SPARKS) this.sparks.shift();
    const u = this.unitsPerMetre;
    const v = new THREE.Vector3(
      Math.random() - 0.5,
      Math.random() - 0.5 + upward,
      Math.random() - 0.5,
    ).normalize();
    v.multiplyScalar(speed * u * (0.4 + Math.random() * 0.8));
    this.sparks.push({
      p: at.clone(),
      v,
      age: 0,
      life: LASER_FX.sparkLife * (0.5 + Math.random()),
    });
  }

  /** Once a frame after `laser.afterPose()`. */
  update(dt: number, laser: BodhiLaser): void {
    const F = LASER_FX;
    const u = this.unitsPerMetre;
    this.time += dt;
    const ph = laser.phase;
    const charging = ph === 'charge' || ph === 'recoil' || ph === 'fire';
    // Charge glow: grows and pulses faster through the charge; steady and bright in the recoil and fire.
    const c = laser.charge;
    const hz = ph === 'charge' ? F.pulseFrom + (F.pulseTo - F.pulseFrom) * c : F.pulseTo * 1.4;
    this.phase += dt * hz * Math.PI * 2;
    const pulse =
      ph === 'fire' ? 0.9 + 0.1 * Math.sin(this.phase) : 0.75 + 0.25 * Math.sin(this.phase);
    const r =
      (F.glowFrom + (F.glowTo - F.glowFrom) * c) *
      (ph === 'recoil' ? 1 + 0.25 * laser.recoil : 1) *
      u;
    const show = charging;
    for (const s of [this.glow, this.core]) {
      s.visible = show;
      s.position.copy(laser.tip);
    }
    const fadeIn = ph === 'charge' ? Math.min(1, c * 4) : 1;
    this.glow.scale.setScalar(2 * r * pulse * fadeIn);
    this.core.scale.setScalar(0.8 * r * pulse * fadeIn);
    // Sparks at the tip (and at the impact while firing).
    const rate =
      ph === 'charge'
        ? F.sparksCharge * c
        : ph === 'recoil'
          ? F.sparksRecoil
          : ph === 'fire'
            ? F.sparksFire * 0.4
            : 0;
    this.emitTip += rate * dt;
    while (this.emitTip >= 1) {
      this.emitTip -= 1;
      this.spawn(laser.tip, F.sparkSpeed * (ph === 'recoil' ? 1.3 : 1), 0.2);
    }
    // Beam.
    const on = laser.beam > 0;
    for (const m of [this.beamCore, this.beamSheath]) m.visible = on;
    this.impact.visible = on;
    if (on) {
      const dir = this.tmp.copy(laser.beamEnd).sub(laser.beamStart);
      const len = dir.length();
      dir.divideScalar(Math.max(1e-6, len));
      const q = new THREE.Quaternion().setFromUnitVectors(this.up, dir);
      const flick = 0.92 + 0.08 * Math.sin(this.time * 71.0);
      for (const [m, rad] of [
        [this.beamCore, F.core],
        [this.beamSheath, F.sheath],
      ] as const) {
        m.position.copy(laser.beamStart);
        m.quaternion.copy(q);
        m.scale.set(rad * u * flick * laser.beam, len, rad * u * flick * laser.beam);
      }
      for (const mat of [this.coreMat, this.sheathMat]) {
        mat.uniforms['uTime']!.value = this.time;
        mat.uniforms['uLength']!.value = len / u;
      }
      this.impact.position.copy(laser.beamEnd);
      this.impact.scale.setScalar(
        (laser.hitting ? 1.6 : 1.1) * u * (0.85 + 0.15 * Math.sin(this.time * 37)),
      );
      this.emitHit += F.sparksFire * dt;
      while (this.emitHit >= 1) {
        this.emitHit -= 1;
        this.spawn(laser.beamEnd, F.sparkSpeed * 1.2, 0.9);
      }
    }
    // Spark motion: gravity, drag, fade.
    const g = 9.8 * u;
    let n = 0;
    for (let i = this.sparks.length - 1; i >= 0; i--) {
      const s = this.sparks[i];
      if (!s) continue;
      s.age += dt;
      if (s.age >= s.life) {
        this.sparks.splice(i, 1);
        continue;
      }
      s.v.y -= g * dt * 0.6;
      s.v.multiplyScalar(Math.max(0, 1 - dt * 1.5));
      s.p.addScaledVector(s.v, dt);
    }
    for (const s of this.sparks) {
      this.positions[n * 3] = s.p.x;
      this.positions[n * 3 + 1] = s.p.y;
      this.positions[n * 3 + 2] = s.p.z;
      this.alphas[n] = 1 - s.age / s.life;
      n++;
    }
    const geo = this.points.geometry;
    geo.setDrawRange(0, n);
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('alpha') as THREE.BufferAttribute).needsUpdate = true;
  }
}
