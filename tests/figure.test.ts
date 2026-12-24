import { describe, expect, it } from 'vitest';
import { bodyUrl } from '../src/game/figure-urls';
import { CAMERA } from '../src/game/config';

describe('figure urls', () => {
  it('loads the body from the models folder', () => {
    expect(bodyUrl()).toBe('/models/bodhi_body_rig.glb');
    expect(bodyUrl('/x/')).toBe('/x/bodhi_body_rig.glb');
  });
});

describe('camera config', () => {
  it('starts outside the orbit minimum distance', () => {
    const [x, y, z] = CAMERA.start;
    const [tx, ty, tz] = CAMERA.debugTarget;
    const distance = Math.hypot(x - tx, y - ty, z - tz);
    expect(distance).toBeGreaterThan(CAMERA.debugMinDistance);
    expect(distance).toBeLessThan(CAMERA.debugMaxDistance);
  });
});
