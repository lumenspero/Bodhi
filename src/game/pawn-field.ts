import * as THREE from 'three';
import { loadGltf } from '../core/assets';
import { PawnMarch, resolvePawnCollisions, type Point } from '../actors/pawn-march';
import { createEyeMaterial, eyeUniformsOf, setEyeTime } from '../fx/eye-material';
import { warmUp } from '../fx/warm-up';
import { tremble } from '../actors/shudder';
import { BELL_STUN, PAWN_EYE, PAWN_EYE_SIZE, PAWN_HIT, PAWN_MARCH, PAWN_POWER } from './config';
import { segmentSphereHit, type ArrowHit } from './segment-hit';
import { segmentCylinderHit } from './bell';

/** The three pawn designs (public/models/pawn_1..3.glb). */
export const PAWN_DESIGNS = [1, 2, 3] as const;

interface PawnView {
  march: PawnMarch;
  /** While spawning: how high the pawn's top may be above the floor now (metres). */
  ceiling: (() => number) | undefined;
  /** Keeps pawns from shuddering in step. */
  phase: number;
  pivot: THREE.Group;
  body: THREE.Object3D;
  eye: THREE.Mesh;
  glow: THREE.Mesh;
  mats: THREE.MeshStandardMaterial[];
  /** Each material's own colour, at full power. */
  colours: THREE.Color[];
}

/** Deterministic 0..1 value from an integer key, so each spawn's variant is repeatable. */
function rnd(k: number): number {
  const s = Math.sin(k * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * A copy of a texture with its own offset and rotation. `clone()` marks the image itself as changed,
 * which would send it to the graphics card again on every spawn; the image is the same, so its
 * version is put back.
 */
export function copyTexture(texture: THREE.Texture): THREE.Texture {
  const { version } = texture.source;
  const copy = texture.clone();
  copy.source.version = version;
  return copy;
}

/** Each spawn gets its own texture offset, rotation and a slight tint, on a copy of the material. */
function varyMaterial(m: THREE.MeshStandardMaterial, k: number): void {
  if (m.map) {
    m.map = copyTexture(m.map);
    m.map.center.set(0.5, 0.5);
    m.map.offset.set(rnd(k + 1), rnd(k + 2));
    m.map.rotation = rnd(k + 3) * Math.PI * 2;
  }
  const b = 0.94 + rnd(k + 4) * 0.12;
  m.color.setRGB(b * (1 + (rnd(k + 5) - 0.5) * 0.08), b, b * (1 + (rnd(k + 6) - 0.5) * 0.08));
}

/** The eye: a unit orb whose `eyeUv` puts Bodhi's eye shader over its front half. */
function orbGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(1, 32, 20);
  const unit = geometry.getAttribute('position');
  const eyeUv = new Float32Array(unit.count * 2);
  for (let i = 0; i < unit.count; i += 1) {
    eyeUv[i * 2] = unit.getX(i);
    eyeUv[i * 2 + 1] = unit.getY(i);
  }
  geometry.setAttribute('eyeUv', new THREE.BufferAttribute(eyeUv, 2));
  return geometry;
}

function orbMaterial(): THREE.Material {
  const material = createEyeMaterial();
  const uniforms = eyeUniformsOf(material);
  if (uniforms !== undefined) uniforms.uOrb.value = 1;
  return material;
}

function glowMaterial(): THREE.Material {
  return new THREE.MeshBasicMaterial({
    color: 0x7fd6ff,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

/**
 * The pawns in the game (M6): spawned at a floor point, they rise, march on the target, collide
 * with each other, stagger and die. World units are metres, as in the pawn dev page
 * (src/debug/pawn-clips.ts, which this follows). Hits and the reach rule are for M5 and M7:
 * `reachedCount` reports pawns that reached the target.
 */
export class PawnField {
  private readonly views: PawnView[] = [];
  private readonly models = new Map<number, Promise<THREE.Object3D>>();
  private seq = 0;
  private elapsed = 0;
  /** Pawns that have reached the target since the start. */
  reachedCount = 0;
  private readonly reported = new WeakSet<PawnMarch>();
  /** Shared by every pawn, so a spawn builds and uploads no geometry. */
  private readonly orb = orbGeometry();
  private readonly ring = new THREE.RingGeometry(0.3, 1.1, 40).rotateX(-Math.PI / 2);
  private warm: Promise<void> | undefined;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly floorY = 0,
  ) {}

  /** Loads every design and warms it up, so no spawn or death has to wait for anything. */
  preload(): Promise<void> {
    this.warm ??= Promise.all(PAWN_DESIGNS.map((d) => this.modelFor(d))).then((models) =>
      this.warmUp(models),
    );
    return this.warm;
  }

  /** Each design, solid and fading, with an eye and a glow: everything a pawn is ever drawn with. */
  private warmUp(models: THREE.Object3D[]): void {
    const objects: THREE.Object3D[] = [
      new THREE.Mesh(this.orb, orbMaterial()),
      new THREE.Mesh(this.ring, glowMaterial()),
    ];
    for (const model of models) {
      for (const fading of [false, true]) {
        const body = model.clone(true);
        body.traverse((o) => {
          if (!(o instanceof THREE.Mesh)) return;
          o.castShadow = true;
          o.receiveShadow = true;
          if (!fading) return;
          const material = (o.material as THREE.MeshStandardMaterial).clone();
          material.transparent = true;
          material.opacity = 0.5;
          o.material = material;
        });
        objects.push(body);
      }
    }
    warmUp(this.scene, objects);
  }

  /** Pawns destroyed by arrows since the start. */
  destroyedCount = 0;
  private readonly destroyedListeners: Array<() => void> = [];
  private readonly reachedListeners: Array<() => void> = [];

  /** Called when an arrow destroys a pawn. */
  onDestroyed(listener: () => void): void {
    this.destroyedListeners.push(listener);
  }

  /** Called when a pawn reaches the player. */
  onReached(listener: () => void): void {
    this.reachedListeners.push(listener);
  }

  /** Takes every pawn away at once (a new game). */
  clear(): void {
    for (const v of this.views) {
      v.march.state = 'gone'; // one still waiting for its model is then never built
      this.dispose(v);
    }
    this.views.length = 0;
    this.powered = true;
    this.power = 1;
    this.halted = false;
  }

  /** Whether Bodhi is there to drive them, and how far their power has followed (0 to 1). */
  private powered = true;
  private halted = false;
  private power = 1;

  /**
   * Bodhi is gone: every pawn drops flat where it is, its eye closes up and it goes dim. One still rising
   * comes up first. They cannot be hit, nor reach anyone, until he is back.
   */
  depower(): void {
    this.powered = false;
    for (const v of this.views) v.ceiling = undefined; // no hand is over it any more
    for (const { march } of this.views) march.riseCeiling = Infinity;
  }

  /** Branch has fallen: they all stop for good, still lit, and those mid-step drop flat. */
  halt(): void {
    this.halted = true;
  }

  /** Bodhi is back: they light up and go on. */
  repower(): void {
    this.powered = true;
  }

  private readonly eyeCentre = new THREE.Vector3();
  private readonly eyeScale = new THREE.Vector3();
  private readonly rayEnd = new THREE.Vector3();
  private readonly localA = new THREE.Vector3();
  private readonly localB = new THREE.Vector3();

  /**
   * Distance along a ray (world `origin`, unit `dir`) to the nearest pawn, or `max` if none is
   * nearer: the reticle's aim point, so arrows fired from the bow converge on the pawn the reticle
   * covers rather than on a point behind it. A pawn here is its eye orb (with the hit margin) and a
   * column under it for the body. A ray that only passes near an eye (PAWN_HIT.aimNear) aims at
   * the eye's depth too, so the arrow passes the eye as far off as the reticle does. Dying pawns
   * are skipped (arrows pass them).
   */
  aimReach(origin: THREE.Vector3, dir: THREE.Vector3, max: number): number {
    this.rayEnd.copy(origin).addScaledVector(dir, max);
    let best = 1;
    for (const v of this.views) {
      const state = v.march.state;
      if (state === 'dying' || state === 'gone' || !v.eye.parent) continue;
      v.eye.updateWorldMatrix(true, false);
      v.eye.getWorldPosition(this.eyeCentre);
      v.eye.getWorldScale(this.eyeScale);
      const eye = segmentSphereHit(
        origin,
        this.rayEnd,
        this.eyeCentre,
        this.eyeScale.x + PAWN_HIT.eyeMargin,
      );
      if (eye !== null) best = Math.min(best, eye);
      // Near miss: the eye's depth along the ray.
      const depth = this.localA.subVectors(this.eyeCentre, origin).dot(dir);
      if (depth > 0 && depth < max) {
        const off = this.localA.addScaledVector(dir, -depth).length();
        if (off < PAWN_HIT.aimNear) best = Math.min(best, depth / max);
      }
      // The body: a column under the eye, in the column's own space (on the y axis).
      this.localA.set(origin.x - this.eyeCentre.x, origin.y, origin.z - this.eyeCentre.z);
      this.localB.set(
        this.rayEnd.x - this.eyeCentre.x,
        this.rayEnd.y,
        this.rayEnd.z - this.eyeCentre.z,
      );
      const top = this.eyeCentre.y - this.eyeScale.x - PAWN_HIT.bodyBelowEye;
      const body = segmentCylinderHit(
        this.localA,
        this.localB,
        PAWN_HIT.bodyRadius,
        this.floorY,
        top,
      );
      if (body !== null) best = Math.min(best, body);
    }
    return best * max;
  }

  /**
   * Tests an arrow's path this step (world, `from` to `to`) against the pawns' eyes. The nearest
   * eye hit takes it: the pawn staggers, or dies at its last HP (and is removed after its death
   * animation). Pawns still rising, already dying, or not yet built are not targets. Returns the
   * nearest hit along the path (applied by the caller), or null.
   */
  probeArrow(from: THREE.Vector3, to: THREE.Vector3): ArrowHit | null {
    let best: PawnView | null = null;
    let bestT = Infinity;
    for (const v of this.views) {
      const state = v.march.state;
      if (state !== 'marching' && state !== 'staggered') continue;
      if (!v.eye.parent || !v.eye.visible) continue;
      v.eye.updateWorldMatrix(true, false);
      v.eye.getWorldPosition(this.eyeCentre);
      v.eye.getWorldScale(this.eyeScale);
      // The orb is a unit sphere scaled to its radius, so its world scale is its world radius.
      const radius = this.eyeScale.x;
      const t = segmentSphereHit(from, to, this.eyeCentre, radius + PAWN_HIT.eyeMargin);
      if (t !== null && t < bestT) {
        bestT = t;
        best = v;
      }
    }
    if (!best || !this.powered) return null;
    const hit = best;
    return {
      t: bestT,
      apply: () => {
        if (hit.march.hit() !== 'dying') return;
        this.destroyedCount += 1;
        for (const listener of this.destroyedListeners) listener();
      },
    };
  }

  /**
   * Debug: the eye centre (world, written to `out`) of the pawn whose eye is nearest the line
   * `origin` + t * `dir`, and its hit radius; null with no pawn. For checking where shots go.
   */
  nearestEye(
    origin: THREE.Vector3,
    dir: THREE.Vector3,
    out: THREE.Vector3,
  ): { radius: number } | null {
    let best = Infinity;
    let radius = 0;
    for (const v of this.views) {
      if (v.march.removed || !v.eye.parent) continue;
      v.eye.updateWorldMatrix(true, false);
      v.eye.getWorldPosition(this.eyeCentre);
      const t = this.localA.subVectors(this.eyeCentre, origin).dot(dir);
      const off = this.localA.addScaledVector(dir, -t).length();
      if (off < best) {
        best = off;
        out.copy(this.eyeCentre);
        radius = v.eye.getWorldScale(this.eyeScale).x + PAWN_HIT.eyeMargin;
      }
    }
    return best < Infinity ? { radius } : null;
  }

  /** Where the standing pawns are. */
  get spots(): Point[] {
    return this.views
      .filter(({ march }) => march.state !== 'dying' && march.state !== 'gone')
      .map(({ march }) => ({ x: march.pose.x, z: march.pose.z }));
  }

  /** Pawns not yet removed (spawning, marching, staggered or dying). */
  get activeCount(): number {
    return this.views.filter((v) => !v.march.removed).length;
  }

  /**
   * Spawns a pawn rising from the floor at (x, z), facing `target`. Refused (false) at the cap
   * (`PAWN_MARCH.maxActive`). `design` defaults to a random one of the three.
   */
  spawn(at: Point, target: Point, hp = 1, design?: number, ceiling?: () => number): boolean {
    if (this.activeCount >= PAWN_MARCH.maxActive) return false;
    const seq = this.seq++;
    const pick = design ?? PAWN_DESIGNS[Math.floor(Math.random() * PAWN_DESIGNS.length)] ?? 1;
    const march = new PawnMarch(at.x, at.z, hp, target);
    // Counted against the cap at once; drawn when its model is ready (normally already loaded).
    const placeholder: PawnView = {
      march,
      ceiling,
      phase: seq * 1.9,
      pivot: new THREE.Group(),
      body: new THREE.Group(),
      eye: new THREE.Mesh(),
      glow: new THREE.Mesh(),
      mats: [],
      colours: [],
    };
    this.views.push(placeholder);
    void this.modelFor(pick).then((model) => this.build(placeholder, model, pick, seq));
    return true;
  }

  /** The bell's stun: how fast the pawns' time runs (0 stopped), and their shudder. */
  readonly stun = { pace: 1, amount: 0, seconds: 0 };

  /**
   * One fixed step: march every pawn on the target, push them apart, pose them. Stunned pawns stop
   * where they are, and cannot reach the player; one that is shot still falls.
   */
  update(dt: number, target: Point): void {
    this.elapsed += dt;
    this.power = this.powered
      ? Math.min(1, this.power + dt / PAWN_POWER.onSeconds)
      : Math.max(0, this.power - dt / PAWN_POWER.offSeconds);
    for (const v of this.views) {
      if (v.march.state === 'spawning' && v.ceiling) v.march.riseCeiling = v.ceiling();
      const { state } = v.march;
      let own = dt;
      if (state === 'marching' || state === 'spawning') own *= this.stun.pace;
      if (state === 'marching') {
        if (!this.powered || this.halted) {
          v.march.rest(dt);
          continue;
        }
        own *= this.power;
      }
      if (own > 0) v.march.update(own, target);
    }
    resolvePawnCollisions(this.views.map((v) => v.march));
    for (const v of this.views) this.pose(v);
    for (let i = this.views.length - 1; i >= 0; i--) {
      const v = this.views[i];
      if (v?.march.removed) {
        this.dispose(v);
        this.views.splice(i, 1);
      }
    }
  }

  private modelFor(design: number): Promise<THREE.Object3D> {
    let m = this.models.get(design);
    if (!m) {
      m = loadGltf(`/models/pawn_${design}.glb`).then((g) => g.scene);
      this.models.set(design, m);
    }
    return m;
  }

  private build(view: PawnView, model: THREE.Object3D, design: number, seq: number): void {
    if (view.march.removed) return; // gone before its model arrived
    const body = model.clone(true);
    view.body = body;
    view.pivot.rotation.order = 'YXZ';
    view.pivot.add(body);
    this.scene.add(view.pivot);
    body.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      o.castShadow = true;
      o.receiveShadow = true;
      const mat = (o.material as THREE.MeshStandardMaterial).clone();
      varyMaterial(mat, seq * 17);
      o.material = mat;
      view.mats.push(mat);
      view.colours.push(mat.color.clone());
    });

    view.glow = new THREE.Mesh(this.ring, glowMaterial());
    view.glow.position.set(view.march.pose.x, this.floorY + 0.01, view.march.pose.z);
    this.scene.add(view.glow);

    // The eye: an orb with Bodhi's eye shader over its front half. Not named eye_*, so
    // applyEyeMaterial (Bodhi's disc eyes) leaves it alone.
    const anchor = PAWN_EYE[Math.min(Math.max(design, 1), PAWN_EYE.length) - 1] ?? PAWN_EYE[0];
    view.eye = new THREE.Mesh(this.orb, orbMaterial());
    view.eye.name = 'orb_pawn';
    view.eye.scale.setScalar(PAWN_EYE_SIZE.radius);
    if (anchor) view.eye.position.set(anchor.x, anchor.y, anchor.z);
    body.add(view.eye);
    this.pose(view);
  }

  private pose(v: PawnView): void {
    const m = v.march;
    const p = m.pose;
    const y = this.floorY;
    if (m.state === 'marching') {
      // The group sits on the grounded base edge; the body hangs off it on the far side.
      const R = PAWN_MARCH.pivotOffset;
      v.pivot.position.set(p.contactX, y, p.contactZ);
      v.body.position.set(-p.side * R, 0, 0);
      v.pivot.rotation.set(0, p.yaw, -p.roll);
    } else if (p.edge === 1) {
      // Stagger and death: pivot on the leading base edge.
      const off = PAWN_MARCH.pivotOffset;
      v.pivot.position.set(p.x + p.headX * off, y + p.rise, p.z + p.headZ * off);
      v.body.position.set(0, 0, -off);
      v.pivot.rotation.set(p.tilt, p.yaw, 0);
    } else {
      // Spawning: upright about the base centre.
      v.pivot.position.set(p.x, y + p.rise, p.z);
      v.body.position.set(0, 0, 0);
      v.pivot.rotation.set(0, p.yaw, 0);
    }
    if (this.stun.amount > 0 && m.state !== 'dying') {
      const { amount, seconds } = this.stun;
      const shake = (amount * Math.PI) / 180;
      v.pivot.rotation.y += tremble(seconds, v.phase) * BELL_STUN.pawnYawDeg * shake;
      v.pivot.rotation.z += tremble(seconds, v.phase + 2.4) * BELL_STUN.pawnRollDeg * shake;
    }
    v.glow.visible = m.state === 'spawning';
    // Without Bodhi: the eye shrinks away and the body dims.
    const power = this.power * this.power * (3 - 2 * this.power);
    v.eye.visible = p.alpha >= 1 && power > 0.01;
    v.eye.scale.setScalar(PAWN_EYE_SIZE.radius * Math.max(0.01, power));
    const light = PAWN_POWER.dim + (1 - PAWN_POWER.dim) * power;
    v.mats.forEach((mat, i) => {
      const own = v.colours[i];
      if (own) mat.color.copy(own).multiplyScalar(light);
    });
    setEyeTime(v.body, this.elapsed);
    for (const mat of v.mats) {
      mat.transparent = p.alpha < 1;
      mat.opacity = p.alpha;
    }
    if (m.reached && !this.reported.has(m)) {
      this.reported.add(m);
      this.reachedCount += 1;
      for (const listener of this.reachedListeners) listener();
    }
  }

  private dispose(v: PawnView): void {
    this.scene.remove(v.pivot);
    this.scene.remove(v.glow);
    (v.glow.material as THREE.Material).dispose();
    (v.eye.material as THREE.Material).dispose();
    for (const m of v.mats) {
      m.map?.dispose();
      m.dispose();
    }
  }
}
