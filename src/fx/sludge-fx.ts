/**
 * The thrown ball and its sludge (M3.2): a lumpy ball of Bodhi's own arm material, and where it lands a
 * splat that spreads slowly over the floor like thick sludge, lingers and slows the player, then sinks
 * away. Droplets fly from the impact. Ball, sludge and droplets all use the arms' spectral material
 * (same tint, rim and glow, sharing its uniforms), so the sludge's raised edges catch the same red rim.
 *
 * Sizes are in metres; `unitsPerMetre` scales them to the scene (1 in the game, 1 / the figure's game
 * scale in the dev viewer).
 */
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { BodhiThrow } from '../actors/bodhi-throw';
import { createSpectralLike } from './spectral-arm';

export const SLUDGE = {
  /** Final radius of a splat (m), how long it takes to spread (s, ease-out), and its slow creep after. */
  radius: 1.9,
  spread: 0.7,
  creep: 0.12,
  /** How long it lingers (s), then sinks away over `fade`. */
  life: 9,
  fade: 1.5,
  /** Speed multiplier for the player standing in it, and the share of its radius that counts. */
  slow: 0.45,
  slowArea: 0.85,
  /** Droplets from each impact. */
  droplets: 26,
  /** Thickness of the sludge at its middle (m); it thins toward the splat's edges and tendrils. */
  thickness: 0.07,
};

/** A blobby splat shape: an alpha mask with tendrils and a few satellite drops, and a vein pattern. */
function splatTexture(seed: number): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  let s = seed >>> 0 || 1;
  const rnd = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  if (g) {
    g.fillStyle = '#000';
    g.fillRect(0, 0, size, size);
    const cx = size / 2;
    // Main body: a wobbly disc.
    g.fillStyle = '#fff';
    g.beginPath();
    const n = 48;
    const lobes = [rnd() * 6, rnd() * 6, rnd() * 6];
    for (let i = 0; i <= n; i++) {
      const a = (i / n) * Math.PI * 2;
      const r =
        size *
        (0.3 +
          0.04 * Math.sin(a * 3 + (lobes[0] ?? 0)) +
          0.03 * Math.sin(a * 5 + (lobes[1] ?? 0)) +
          0.02 * Math.sin(a * 9 + (lobes[2] ?? 0)));
      const x = cx + Math.cos(a) * r;
      const y = cx + Math.sin(a) * r;
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.fill();
    // Tendrils and satellite drops.
    for (let k = 0; k < 9; k++) {
      const a = rnd() * Math.PI * 2;
      const len = size * (0.08 + rnd() * 0.14);
      const r0 = size * 0.28;
      g.lineWidth = size * (0.02 + rnd() * 0.03);
      g.lineCap = 'round';
      g.strokeStyle = '#fff';
      g.beginPath();
      g.moveTo(cx + Math.cos(a) * r0, cx + Math.sin(a) * r0);
      g.lineTo(cx + Math.cos(a) * (r0 + len), cx + Math.sin(a) * (r0 + len));
      g.stroke();
      g.beginPath();
      g.arc(
        cx + Math.cos(a) * (r0 + len + size * 0.04),
        cx + Math.sin(a) * (r0 + len + size * 0.04),
        size * (0.01 + rnd() * 0.02),
        0,
        Math.PI * 2,
      );
      g.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

/**
 * The sludge's surface for one mask: a grid on the floor, raised where the mask is (blurred, so it
 * swells in the middle and thins to its edges), in metres up; x and z span one unit.
 */
function splatGeometry(mask: THREE.CanvasTexture, thickness: number): THREE.BufferGeometry {
  const n = 64;
  const geo = new THREE.PlaneGeometry(1, 1, n, n).rotateX(-Math.PI / 2);
  const img = mask.image as HTMLCanvasElement;
  const g = img.getContext('2d');
  if (!g) return geo;
  const size = img.width;
  const data = g.getImageData(0, 0, size, size).data;
  // Coverage on an (n+1)^2 grid, then a few box blurs (a soft swell rather than a flat sheet).
  let cov = new Float32Array((n + 1) * (n + 1));
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      const x = Math.min(size - 1, Math.round((i / n) * (size - 1)));
      const y = Math.min(size - 1, Math.round((j / n) * (size - 1)));
      cov[j * (n + 1) + i] = (data[(y * size + x) * 4] ?? 0) / 255;
    }
  }
  for (let pass = 0; pass < 3; pass++) {
    const next = new Float32Array(cov.length);
    for (let j = 0; j <= n; j++) {
      for (let i = 0; i <= n; i++) {
        let sum = 0;
        let cnt = 0;
        for (let dj = -2; dj <= 2; dj++) {
          for (let di = -2; di <= 2; di++) {
            const ii = i + di;
            const jj = j + dj;
            if (ii < 0 || jj < 0 || ii > n || jj > n) continue;
            sum += cov[jj * (n + 1) + ii] ?? 0;
            cnt++;
          }
        }
        next[j * (n + 1) + i] = sum / cnt;
      }
    }
    cov = next;
  }
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
  for (let k = 0; k < pos.count; k++) {
    // The plane's uv matches the alpha map's lookup (v up), so sample the mask the same way.
    const i = Math.round(uv.getX(k) * n);
    const j = Math.round((1 - uv.getY(k)) * n);
    const c = cov[j * (n + 1) + i] ?? 0;
    const x = pos.getX(k);
    const z = pos.getZ(k);
    const ripple = 1 + 0.12 * Math.sin(x * 37 + z * 11) * Math.sin(z * 29 - x * 7);
    pos.setY(k, thickness * Math.pow(c, 0.7) * ripple);
  }
  geo.computeVertexNormals();
  return geo;
}

interface Puddle {
  mesh: THREE.Mesh;
  centre: THREE.Vector3;
  age: number;
}

interface Droplet {
  mesh: THREE.Mesh;
  v: THREE.Vector3;
  age: number;
  life: number;
}

/** The balls in flight and the sludge on the floor. Add `group` to the scene; update once a frame. */
export class SludgeField {
  readonly group = new THREE.Group();
  private readonly puddles: Puddle[] = [];
  private readonly droplets: Droplet[] = [];
  private readonly masks: THREE.CanvasTexture[];
  private readonly balls = new Map<BodhiThrow, THREE.Mesh>();
  private readonly splatGeos: THREE.BufferGeometry[];
  private readonly dropGeo: THREE.BufferGeometry;
  private dropMat: THREE.MeshStandardMaterial;
  /** The arm material the sludge copies (set by the first thrower). */
  private armMaterial: THREE.Material | null = null;
  private readonly q = new THREE.Quaternion();
  private readonly ax = new THREE.Vector3();

  constructor(
    private readonly floorY: number,
    private readonly unitsPerMetre = 1,
  ) {
    this.masks = [11, 23, 37, 51].map((s) => splatTexture(s));
    this.splatGeos = this.masks.map((m) => splatGeometry(m, SLUDGE.thickness));
    this.dropGeo = mergeVertices(new THREE.IcosahedronGeometry(1, 3).deleteAttribute('normal'));
    this.dropGeo.computeVertexNormals();
    this.dropMat = createSpectralLike(null, false);
  }

  /**
   * Gives a thrower its ball: a lumpy sphere in a spectral material matching `material` (the arm's own,
   * so it reads as a piece of the arm, with the arm's rim and glow). The sludge it leaves matches too.
   */
  addThrower(thrower: BodhiThrow, material: THREE.Material): void {
    if (!this.armMaterial) {
      this.armMaterial = material;
      this.dropMat.dispose();
      this.dropMat = createSpectralLike(material, false);
    }
    // (indexed, so the lumps shade smooth like the arm, not faceted)
    const geo = mergeVertices(new THREE.IcosahedronGeometry(1, 5).deleteAttribute('normal'));
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).normalize();
      const lump =
        1 +
        0.09 * Math.sin(v.x * 7 + 1.3) * Math.sin(v.y * 6 + 0.4) +
        0.05 * Math.sin(v.z * 11 + v.x * 4);
      v.multiplyScalar(lump);
      pos.setXYZ(i, v.x, v.y, v.z);
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, createSpectralLike(material));
    mesh.castShadow = true;
    mesh.visible = false;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    this.balls.set(thrower, mesh);
  }

  /** The player's speed multiplier at a floor position (1 outside the sludge). */
  slowAt(p: THREE.Vector3): number {
    for (const pd of this.puddles) {
      // (the splat's body fills 0.6 of the half width; tendrils and drops lie outside)
      const r = pd.mesh.scale.x * 0.5 * 0.6 * SLUDGE.slowArea;
      if (Math.hypot(p.x - pd.centre.x, p.z - pd.centre.z) < r) return SLUDGE.slow;
    }
    return 1;
  }

  /** A puddle's own material (its opacity fades on its own), disposed with the puddle. */
  private splatMaterial(mask: THREE.Texture | undefined): THREE.MeshStandardMaterial {
    const mat = createSpectralLike(this.armMaterial, false);
    mat.alphaMap = mask ?? null;
    mat.transparent = true;
    mat.depthWrite = false;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = -2;
    mat.polygonOffsetUnits = -2;
    return mat;
  }

  /** One of everything a throw draws (for `warmUp`): the balls, a droplet and each splat shape. */
  warmUpObjects(): THREE.Object3D[] {
    const splats = this.splatGeos.map((geo, i) => {
      const mesh = new THREE.Mesh(geo, this.splatMaterial(this.masks[i]));
      mesh.receiveShadow = true;
      return mesh;
    });
    const balls = [...this.balls.values()].map((ball) => ball.clone());
    return [...balls, new THREE.Mesh(this.dropGeo, this.dropMat), ...splats];
  }

  /** Splat at a floor point. */
  splat(at: THREE.Vector3): void {
    const u = this.unitsPerMetre;
    const pick = Math.floor(Math.random() * this.masks.length);
    const mask = this.masks[pick] ?? this.masks[0];
    const geo = this.splatGeos[pick] ?? this.splatGeos[0];
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, this.splatMaterial(mask));
    mesh.position.set(at.x, this.floorY + 0.002 * u, at.z);
    mesh.rotation.y = Math.random() * Math.PI * 2;
    mesh.scale.set(0.3 * u, 0.3 * u, 0.3 * u);
    mesh.receiveShadow = true;
    mesh.renderOrder = 2;
    this.group.add(mesh);
    this.puddles.push({ mesh, centre: at.clone().setY(this.floorY), age: 0 });
    for (let i = 0; i < SLUDGE.droplets; i++) {
      const m = new THREE.Mesh(this.dropGeo, this.dropMat);
      m.scale.setScalar((0.06 + Math.random() * 0.1) * u);
      m.position.copy(at).setY(this.floorY + 0.1 * u);
      const a = Math.random() * Math.PI * 2;
      const sp = (1.5 + Math.random() * 3.5) * u;
      this.group.add(m);
      this.droplets.push({
        mesh: m,
        v: new THREE.Vector3(Math.cos(a) * sp, (1.5 + Math.random() * 3) * u, Math.sin(a) * sp),
        age: 0,
        life: 0.5 + Math.random() * 0.5,
      });
    }
  }

  /** Takes every puddle and droplet off the floor at once (a new game). */
  clear(): void {
    for (const p of this.puddles) {
      this.group.remove(p.mesh);
      (p.mesh.material as THREE.Material).dispose();
    }
    this.puddles.length = 0;
    for (const d of this.droplets) this.group.remove(d.mesh);
    this.droplets.length = 0;
  }

  update(dt: number, throwers: readonly BodhiThrow[]): void {
    const u = this.unitsPerMetre;
    for (const th of throwers) {
      const mesh = this.balls.get(th);
      if (!mesh) continue;
      const b = th.ball;
      mesh.visible = b.state !== 'none' && b.scale > 0.01;
      if (mesh.visible) {
        mesh.position.copy(b.position);
        mesh.scale.setScalar(th.ballRadius * Math.max(0.01, b.scale));
        if (b.state === 'flying') {
          this.q.setFromAxisAngle(this.ax.copy(b.spinAxis), b.spin * dt);
          mesh.quaternion.premultiply(this.q);
        }
      }
      if (th.landed) this.splat(th.landed.at);
    }
    // Puddles: spread fast then creep, linger, sink away.
    for (let i = this.puddles.length - 1; i >= 0; i--) {
      const p = this.puddles[i];
      if (!p) continue;
      p.age += dt;
      const k = Math.min(1, p.age / SLUDGE.spread);
      const spread = 1 - Math.pow(1 - k, 3);
      const R =
        SLUDGE.radius *
        (0.15 + 0.85 * spread) *
        (1 + SLUDGE.creep * Math.min(1, p.age / SLUDGE.life));
      const fade = 1 - THREE.MathUtils.smoothstep(p.age, SLUDGE.life, SLUDGE.life + SLUDGE.fade);
      const w = 2 * R * u * (0.85 + 0.15 * fade);
      // Thickest just after the impact, settling as it spreads; sinks as it fades.
      const h = u * (1.6 - 0.6 * spread) * fade;
      p.mesh.scale.set(w, Math.max(1e-4, h), w);
      (p.mesh.material as THREE.MeshStandardMaterial).opacity = fade;
      if (p.age > SLUDGE.life + SLUDGE.fade) {
        this.group.remove(p.mesh);
        (p.mesh.material as THREE.Material).dispose();
        this.puddles.splice(i, 1);
      }
    }
    // Droplets: thrown out, fall, and stick.
    for (let i = this.droplets.length - 1; i >= 0; i--) {
      const d = this.droplets[i];
      if (!d) continue;
      d.age += dt;
      if (d.mesh.position.y > this.floorY + 0.02 * u) {
        d.v.y -= 9.8 * u * dt;
        d.mesh.position.addScaledVector(d.v, dt);
        d.mesh.scale.multiplyScalar(1 + dt * 0.6);
      } else {
        d.mesh.position.y = this.floorY + 0.01 * u;
        d.mesh.scale.y = Math.max(0.15 * d.mesh.scale.x, d.mesh.scale.y * (1 - dt * 6));
      }
      if (d.age > d.life + 2.5) {
        this.group.remove(d.mesh);
        this.droplets.splice(i, 1);
      }
    }
  }
}
