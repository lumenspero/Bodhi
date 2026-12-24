import { describe, expect, it } from 'vitest';
import { MENU_CAMERA } from '../src/game/config';
import { MenuCamera } from '../src/camera/menu-camera';

const FRAME = 1 / 60;

describe('MenuCamera', () => {
  it('starts on its framing and is settled', () => {
    const camera = new MenuCamera();
    expect(camera.settled).toBe(true);
    expect(camera.fov).toBe(MENU_CAMERA.fov);
  });

  it('eases to a new framing without overshooting', () => {
    const camera = new MenuCamera({
      ...MENU_CAMERA,
      position: { x: 5, y: 1, z: 0 },
    });
    let peak = 0;
    for (let t = 0; t < 4; t += FRAME) {
      camera.update(FRAME);
      peak = Math.max(peak, camera.position.x);
    }
    expect(peak).toBeLessThanOrEqual(5 + 1e-6);
    expect(camera.position.x).toBeCloseTo(5, 2);
  });

  it('does not move when dt is zero', () => {
    const camera = new MenuCamera({ ...MENU_CAMERA, position: { x: 5, y: 1, z: 0 } });
    const before = { ...camera.position };
    camera.update(0);
    expect(camera.position).toEqual(before);
  });
});
