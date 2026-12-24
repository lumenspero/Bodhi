import { describe, expect, it } from 'vitest';
import { FREE_CAM } from '../src/game/config';
import { FreeCam } from '../src/camera/free-cam';
import type { ControlState } from '../src/input/controls';

const idle: ControlState = {
  move: { x: 0, z: 0 },
  look: { dx: 0, dy: 0 },
  aiming: false,
  fire: false,
  fireHeld: false,
  up: 0,
};

describe('FreeCam', () => {
  it('starts facing the look point, so the switch does not jump', () => {
    const cam = FreeCam.fromLookAt({ x: 0, y: 1, z: 4 }, { x: 0, y: 1, z: 0 });
    const f = cam.forward;
    expect(f.z).toBeCloseTo(-1, 6);
    expect(f.y).toBeCloseTo(0, 6);
  });

  it('flies forward along the view and up with Q/E', () => {
    const cam = new FreeCam({ x: 0, y: 2, z: 0 }, 0, 0);
    cam.update(1, { ...idle, move: { x: 0, z: 1 } });
    expect(cam.position.z).toBeCloseTo(FREE_CAM.speed, 6);
    cam.update(0.5, { ...idle, up: 1 });
    expect(cam.position.y).toBeGreaterThan(2);
  });

  it('stays inside the room and above the floor', () => {
    const cam = new FreeCam({ x: 0, y: 2, z: 0 }, 0, 0);
    for (let i = 0; i < 1000; i += 1) cam.update(0.1, { ...idle, move: { x: 0, z: 1 } });
    expect(cam.position.z).toBeLessThanOrEqual(FREE_CAM.bounds.z);
    cam.update(10, { ...idle, up: -1 });
    expect(cam.position.y).toBeGreaterThanOrEqual(FREE_CAM.minY);
  });
});
