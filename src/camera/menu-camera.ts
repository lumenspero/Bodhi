import type * as THREE from 'three';
import { MENU_CAMERA } from '../game/config';
import { smoothDamp } from './ots-rig';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** A framing to ease towards. */
export interface MenuFraming {
  readonly position: Vec3;
  readonly lookAt: Vec3;
  readonly fov: number;
  readonly smoothTime: number;
}

/**
 * The menu camera (§6.5, `menu_fullbody`): a fixed framing of the full figure, eased between
 * positions with the same critically damped springs as the OTS rig. Used while the floating menu
 * is up.
 */
export class MenuCamera {
  readonly position: Vec3;
  readonly lookAt: Vec3;
  private positionVelocity: Vec3 = { x: 0, y: 0, z: 0 };
  private lookVelocity: Vec3 = { x: 0, y: 0, z: 0 };
  private fovVelocity = 0;
  fov: number = MENU_CAMERA.fov;

  constructor(private readonly goal: MenuFraming = MENU_CAMERA) {
    this.position = { ...goal.position };
    this.lookAt = { ...goal.lookAt };
  }

  /** Moves the camera towards its framing. A `dt` of zero leaves it where it is. */
  update(dt: number): void {
    for (const axis of ['x', 'y', 'z'] as const) {
      const p = smoothDamp(
        this.position[axis],
        this.goal.position[axis],
        this.positionVelocity[axis],
        MENU_CAMERA.smoothTime,
        dt,
      );
      this.position[axis] = p.value;
      this.positionVelocity[axis] = p.velocity;
      const l = smoothDamp(
        this.lookAt[axis],
        this.goal.lookAt[axis],
        this.lookVelocity[axis],
        MENU_CAMERA.smoothTime,
        dt,
      );
      this.lookAt[axis] = l.value;
      this.lookVelocity[axis] = l.velocity;
    }
    const f = smoothDamp(this.fov, this.goal.fov, this.fovVelocity, MENU_CAMERA.smoothTime, dt);
    this.fov = f.value;
    this.fovVelocity = f.velocity;
  }

  /** Copies the framing onto a three.js camera. */
  apply(camera: THREE.PerspectiveCamera): void {
    camera.position.set(this.position.x, this.position.y, this.position.z);
    camera.lookAt(this.lookAt.x, this.lookAt.y, this.lookAt.z);
    camera.fov = this.fov;
    camera.updateProjectionMatrix();
  }

  /** True once the camera has settled on its framing. */
  get settled(): boolean {
    const d = Math.hypot(
      this.position.x - this.goal.position.x,
      this.position.y - this.goal.position.y,
      this.position.z - this.goal.position.z,
    );
    return d < 1e-3 && Math.abs(this.fov - this.goal.fov) < 1e-2;
  }
}
