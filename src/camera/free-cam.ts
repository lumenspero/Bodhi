import type * as THREE from 'three';
import { FREE_CAM } from '../game/config';
import type { ControlState } from '../input/controls';

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Free cam (§4.6, the Camera option): flies around the room. WASD moves along the view, Q and E
 * go down and up, and mouse or touch look turns the view. Clamped to the room volume.
 */
export class FreeCam {
  readonly position: Vec3;
  yaw: number;
  pitch: number;

  constructor(position: Vec3, yaw: number, pitch: number) {
    this.position = { ...position };
    this.yaw = yaw;
    this.pitch = pitch;
  }

  /** A free cam that starts where `from` looks at `look`, so the switch does not jump. */
  static fromLookAt(from: Vec3, look: Vec3): FreeCam {
    const dx = look.x - from.x;
    const dy = look.y - from.y;
    const dz = look.z - from.z;
    const length = Math.hypot(dx, dy, dz) || 1;
    return new FreeCam(from, Math.atan2(dx, dz), Math.asin(dy / length));
  }

  /** The direction the camera looks in. */
  get forward(): Vec3 {
    const cos = Math.cos(this.pitch);
    return { x: cos * Math.sin(this.yaw), y: Math.sin(this.pitch), z: cos * Math.cos(this.yaw) };
  }

  update(dt: number, input: ControlState): void {
    const step = Math.max(0, dt);
    this.yaw -= input.look.dx * FREE_CAM.lookSensitivity;
    this.pitch = Math.min(
      1.5,
      Math.max(-1.5, this.pitch - input.look.dy * FREE_CAM.lookSensitivity),
    );
    const forward = this.forward;
    const right = { x: -Math.cos(this.yaw), z: Math.sin(this.yaw) };
    const speed = FREE_CAM.speed * step;
    this.position.x += (forward.x * input.move.z + right.x * input.move.x) * speed;
    this.position.y += (forward.y * input.move.z + input.up) * speed;
    this.position.z += (forward.z * input.move.z + right.z * input.move.x) * speed;
    const { bounds } = FREE_CAM;
    this.position.x = Math.min(bounds.x, Math.max(-bounds.x, this.position.x));
    this.position.z = Math.min(bounds.z, Math.max(-bounds.z, this.position.z));
    this.position.y = Math.min(bounds.y, Math.max(FREE_CAM.minY, this.position.y));
  }

  apply(camera: THREE.PerspectiveCamera): void {
    const f = this.forward;
    camera.position.set(this.position.x, this.position.y, this.position.z);
    camera.lookAt(this.position.x + f.x, this.position.y + f.y, this.position.z + f.z);
  }
}
