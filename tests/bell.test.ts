import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Bell, Swing, createBellSet, hangModel, segmentCylinderHit } from '../src/game/bell';
import { BELLS } from '../src/game/config';

const v = (x: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(x, y, z);

describe('segmentCylinderHit', () => {
  it('finds where a segment first crosses the side', () => {
    const t = segmentCylinderHit(v(-5, -2, 0), v(5, -2, 0), 1, -4, 0);
    expect(t).toBeCloseTo(0.4, 6);
  });

  it('misses beside, above and below', () => {
    expect(segmentCylinderHit(v(-5, -2, 3), v(5, -2, 3), 1, -4, 0)).toBeNull();
    expect(segmentCylinderHit(v(-5, 1, 0), v(5, 1, 0), 1, -4, 0)).toBeNull();
    expect(segmentCylinderHit(v(-5, -5, 0), v(5, -5, 0), 1, -4, 0)).toBeNull();
  });

  it('stops short segments that end before the bell', () => {
    expect(segmentCylinderHit(v(-5, -2, 0), v(-2, -2, 0), 1, -4, 0)).toBeNull();
  });

  it('hits through the top, and from inside', () => {
    expect(segmentCylinderHit(v(0, 2, 0), v(0, -2, 0), 1, -4, 0)).toBeCloseTo(0.5, 6);
    expect(segmentCylinderHit(v(0, -2, 0), v(5, -2, 0), 1, -4, 0)).toBe(0);
  });

  it('catches a fast arrow that crosses the bell in one step', () => {
    expect(segmentCylinderHit(v(-30, -1, 0.5), v(30, -1, 0.5), 1, -4, 0)).not.toBeNull();
  });
});

describe('Swing push', () => {
  it('eases the push in instead of jumping to speed', () => {
    const s = new Swing({ length: 6, damping: 0.5, maxAngle: 0.4 });
    s.kick(0.3, 0);
    s.step(1 / 60);
    expect(s.vx).toBeGreaterThan(0);
    expect(s.vx).toBeLessThan(0.1);
    for (let i = 0; i < 60; i++) s.step(1 / 60);
    // After a second the whole push has been taken up, and only the pendulum's own pull remains.
    expect(s.x).toBeGreaterThan(0);
  });
});

describe('Swing', () => {
  const swing = (): Swing => new Swing({ length: 6, damping: 0.5, maxAngle: 0.4 });

  it('swings at the pendulum period, about 4.9 s for 6 m', () => {
    const s = swing();
    s.kick(0.3, 0);
    let crossings = 0;
    let last = s.x;
    let t = 0;
    const times: number[] = [];
    while (t < 12) {
      s.step(1 / 60);
      t += 1 / 60;
      if (last < 0 && s.x >= 0) {
        crossings += 1;
        times.push(t);
      }
      last = s.x;
    }
    expect(crossings).toBeGreaterThanOrEqual(2);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeGreaterThan(4.7);
    expect((times[1] ?? 0) - (times[0] ?? 0)).toBeLessThan(5.1);
  });

  it('fades out and then rests exactly', () => {
    const s = swing();
    s.kick(0.3, 0.2);
    for (let i = 0; i < 60 * 80; i++) s.step(1 / 60);
    expect(s.moving).toBe(false);
    expect(s.x).toBe(0);
  });

  it('never tilts past the largest angle', () => {
    const s = swing();
    s.kick(5, 5);
    for (let i = 0; i < 600; i++) {
      s.step(1 / 60);
      expect(Math.hypot(s.x, s.z)).toBeLessThanOrEqual(0.4 + 1e-9);
    }
  });
});

function box(): THREE.Mesh {
  // 2 wide, 4 tall, 2 deep, off to one side and low: placement must centre it and hang it.
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 4, 2), new THREE.MeshBasicMaterial());
  mesh.position.set(5, -3, 7);
  return mesh;
}

describe('hangModel', () => {
  it('sizes the model, centres it and hangs its top under the chain', () => {
    const pivot = new THREE.Group();
    const holder = new THREE.Group();
    holder.add(box());
    pivot.add(holder);
    const shape = hangModel(holder, pivot, { height: 6, chain: 3, hitRadius: 0.8 });
    pivot.updateMatrixWorld(true);
    const bounds = new THREE.Box3().setFromObject(holder);
    expect(bounds.max.y).toBeCloseTo(-3, 5);
    expect(bounds.min.y).toBeCloseTo(-9, 5);
    expect((bounds.min.x + bounds.max.x) / 2).toBeCloseTo(0, 5);
    expect((bounds.min.z + bounds.max.z) / 2).toBeCloseTo(0, 5);
    expect(shape.yMax).toBe(-3);
    expect(shape.yMin).toBe(-9);
    // 4 tall scaled to 6 makes the box 3 wide; 0.8 of half of that.
    expect(shape.radius).toBeCloseTo(1.2, 5);
  });
});

describe('Bell', () => {
  const makeBell = (): Bell => {
    const pivot = new THREE.Group();
    const holder = new THREE.Group();
    holder.add(box());
    pivot.add(holder);
    const shape = hangModel(holder, pivot, { height: 6, chain: 3, hitRadius: 0.8 });
    return new Bell(holder, shape, 0, v(0, 18, 0), 0, null);
  };

  it('is pushed away from an arrow that hits it, and rings', () => {
    const bell = makeBell();
    // An arrow travelling toward -z through the middle of the bell (y 18 - 6 = 12).
    expect(bell.hit(v(0, 12, 5), v(0, 12, 0))).not.toBeNull();
    bell.update(0.1); // the push is taken up over a moment
    expect(bell.swing.vx).toBeGreaterThan(0); // positive x tilt moves the bell toward -z
    expect(Math.abs(bell.swing.vz)).toBeLessThan(1e-9);
    expect(bell.ring).toBeGreaterThan(0.9); // just struck: it has only faded a little in the 0.1 s above
    // A hit from the -x side pushes toward +x: positive z tilt.
    const other = makeBell();
    other.hit(v(-5, 12, 0), v(0, 12, 0));
    other.update(0.1);
    expect(other.swing.vz).toBeGreaterThan(0);
  });

  it('hits only where the bell is, and not when it has swung away', () => {
    const bell = makeBell();
    expect(bell.hit(v(0, 12, 10), v(0, 12, 8))).toBeNull(); // stops short
    expect(bell.hit(v(0, 2, 10), v(0, 2, -10))).toBeNull(); // far below
    bell.root.rotation.z = 0.4;
    bell.root.updateMatrixWorld(true);
    // Swung 0.4 rad: the bell's middle is about 2.3 m toward +x at 6 m down.
    expect(bell.hit(v(-3, 12, 10), v(-3, 12, -10))).toBeNull();
  });

  it('settles over time after a hit', () => {
    const bell = makeBell();
    bell.hit(v(0, 12, 5), v(0, 12, 0));
    for (let i = 0; i < 60 * 90; i++) bell.update(1 / 60);
    expect(bell.root.rotation.x).toBe(0);
    expect(bell.ring).toBe(0);
  });
});

describe('createBellSet', () => {
  it('reports a hit once, to the listeners, with the bell and a position', () => {
    const make = (index: number, x: number): Bell => {
      const pivot = new THREE.Group();
      const holder = new THREE.Group();
      holder.add(box());
      pivot.add(holder);
      const shape = hangModel(holder, pivot, { height: 6, chain: 3, hitRadius: 0.8 });
      return new Bell(holder, shape, index, v(x, 18, 0), 0, null);
    };
    const set = createBellSet([make(0, -6), make(1, 6)]);
    const rings: Array<{ index: number; strength: number; x: number }> = [];
    set.onRing((ring) =>
      rings.push({ index: ring.index, strength: ring.strength, x: ring.position.x }),
    );
    expect(set.hit(v(6, 12, 5), v(6, 12, 0))).toBe(true);
    expect(set.hit(v(0, 12, 5), v(0, 12, 0))).toBe(false);
    expect(rings).toHaveLength(1);
    expect(rings[0]?.index).toBe(1);
    expect(rings[0]?.strength).toBeGreaterThan(0);
    expect(rings[0]?.x).toBeCloseTo(6, 5);
  });
});

describe('BELLS config', () => {
  it('keeps the bells inside the room and apart enough to swing', () => {
    const [a, b] = BELLS.positions;
    expect(Math.abs((a?.x ?? 0) - (b?.x ?? 0))).toBeGreaterThan(8);
    // The lowest part hangs well clear of the floor.
    expect(BELLS.bottom).toBeGreaterThan(2);
  });
});
