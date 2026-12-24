import { describe, expect, it } from 'vitest';
import { PawnMarch, resolvePawnCollisions } from '../src/actors/pawn-march';
import { PAWN_MARCH } from '../src/game/config';

const far = { x: 0, z: 30 };
const DT = 1 / 60;

function spawned(x: number, z: number, hp: number, target = far): PawnMarch {
  const p = new PawnMarch(x, z, hp, target);
  p.update(PAWN_MARCH.spawnRiseSeconds + 0.001, target);
  return p;
}

describe('PawnMarch', () => {
  it('rises from below the floor, then marches', () => {
    const p = new PawnMarch(0, 0, 1, far);
    expect(p.pose.rise).toBeLessThan(0);
    p.update(PAWN_MARCH.spawnRiseSeconds + 0.01, far);
    expect(p.state).toBe('marching');
    expect(p.pose.rise).toBe(0);
  });

  it('never moves the grounded edge while standing on it, and the body never jumps', () => {
    const p = spawned(0, 0, 1);
    let prev = {
      x: p.pose.x,
      z: p.pose.z,
      cx: p.pose.contactX,
      cz: p.pose.contactZ,
      side: p.pose.side,
    };
    const R = PAWN_MARCH.pivotOffset;
    for (let i = 0; i < 600; i++) {
      p.update(DT, far);
      const q = p.pose;
      // The base centre moves continuously: no frame moves it more than a few centimetres.
      expect(Math.hypot(q.x - prev.x, q.z - prev.z)).toBeLessThan(0.03);
      if (q.side === prev.side) {
        expect(q.contactX).toBe(prev.cx);
        expect(q.contactZ).toBe(prev.cz);
      }
      // The body stays one half-width from its grounded edge.
      expect(Math.hypot(q.x - q.contactX, q.z - q.contactZ)).toBeLessThanOrEqual(R + 1e-9);
      prev = { x: q.x, z: q.z, cx: q.contactX, cz: q.contactZ, side: q.side };
    }
  });

  it('changes the grounded edge only when flat, alternating sides', () => {
    const p = spawned(0, 0, 1);
    let side = p.pose.side;
    let changes = 0;
    for (let i = 0; i < 600; i++) {
      const before = p.pose.roll;
      p.update(DT, far);
      if (p.pose.side !== side) {
        changes += 1;
        expect(Math.abs(before)).toBeLessThan(0.02);
        side = p.pose.side;
      }
    }
    expect(changes).toBeGreaterThanOrEqual(10);
  });

  it('advances toward the player by turning about the grounded edge', () => {
    const p = spawned(0, 0, 1);
    for (let i = 0; i < 600; i++) p.update(DT, far);
    expect(p.pose.tilt).toBe(0);
    expect(p.pose.z).toBeGreaterThan(4);
    expect(Math.abs(p.pose.x)).toBeLessThan(0.5);
  });

  it('turns to follow a moved player', () => {
    const p = spawned(0, 0, 1);
    const side = { x: 30, z: 0 };
    for (let i = 0; i < 900; i++) p.update(DT, side);
    expect(p.pose.x).toBeGreaterThan(2);
    expect(p.pose.headX).toBeGreaterThan(0.9);
  });

  it('a stagger holds still, then marches on', () => {
    const p = spawned(0, 0, 3);
    p.update(0.3, far);
    const before = { x: p.pose.x, z: p.pose.z };
    expect(p.hit()).toBe('stagger');
    p.update(PAWN_MARCH.staggerSeconds * 0.5, far);
    expect(p.pose.x).toBeCloseTo(before.x, 9);
    expect(p.pose.z).toBeCloseTo(before.z, 9);
    expect(p.pose.tilt).toBeLessThan(0);
    p.update(PAWN_MARCH.staggerSeconds, far);
    expect(p.state).toBe('marching');
  });

  it('the last HP kills, then the pawn is removed after the fall and fade', () => {
    const p = spawned(0, 0, 1);
    expect(p.hit()).toBe('dying');
    expect(p.hit()).toBe('ignored');
    const total =
      PAWN_MARCH.deathCrackSeconds + PAWN_MARCH.deathFallSeconds + PAWN_MARCH.deathFadeSeconds;
    p.update(total + 0.1, far);
    expect(p.removed).toBe(true);
  });

  it('marks reach, finishes its step flat and stops', () => {
    const near = { x: 0, z: PAWN_MARCH.reachRadius * 0.5 };
    const p = spawned(0, 0, 1, near);
    p.update(0.1, near);
    expect(p.reached).toBe(true);
    p.update(PAWN_MARCH.stepSeconds, near);
    const z = p.pose.z;
    expect(p.pose.roll).toBeCloseTo(0, 9);
    p.update(5, near);
    expect(p.pose.z).toBe(z);
  });

  it('pushes overlapping pawns apart to two body radii', () => {
    const a = spawned(0, 0, 1);
    const b = spawned(0.2, 0, 1);
    resolvePawnCollisions([a, b]);
    const d = Math.hypot(b.pose.x - a.pose.x, b.pose.z - a.pose.z);
    expect(d).toBeGreaterThanOrEqual(2 * PAWN_MARCH.bodyRadius - 1e-9);
  });

  it('a pushed walking pawn keeps its grounded edge with its body', () => {
    const a = spawned(0, 0, 1);
    const b = spawned(0.2, 0, 1);
    const x0 = a.pose.x;
    const cx0 = a.pose.contactX;
    resolvePawnCollisions([a, b]);
    expect(a.pose.x - x0).toBeCloseTo(a.pose.contactX - cx0, 9);
  });

  it('a dying pawn is not pushed', () => {
    const a = spawned(0, 0, 1);
    const b = spawned(0.2, 0, 1);
    a.hit();
    const x0 = a.pose.x;
    resolvePawnCollisions([a, b]);
    expect(a.pose.x).toBe(x0);
  });

  it('leaves pawns that are already apart alone', () => {
    const a = spawned(0, 0, 1);
    const b = spawned(5, 0, 1);
    const ax = a.pose.x;
    resolvePawnCollisions([a, b]);
    expect(a.pose.x).toBe(ax);
  });
});

describe('spawn ceiling (slam lift-off)', () => {
  it('holds the top under the ceiling, never sinks, then rises freely', () => {
    const p = new PawnMarch(0, 0, 1, { x: 0, z: 10 });
    p.riseCeiling = 0.5;
    for (let i = 0; i < 60; i++) p.update(1 / 60, { x: 0, z: 10 });
    const top = PAWN_MARCH.spawnDepth + p.pose.rise;
    expect(top).toBeLessThanOrEqual(0.5 + 1e-6);
    expect(top).toBeGreaterThan(0.45);
    expect(p.state).toBe('spawning');
    p.riseCeiling = 0.2; // the hand dips: the pawn holds, it does not sink
    p.update(1 / 60, { x: 0, z: 10 });
    expect(PAWN_MARCH.spawnDepth + p.pose.rise).toBeCloseTo(top, 6);
    p.riseCeiling = Infinity;
    for (let i = 0; i < 60; i++) p.update(1 / 60, { x: 0, z: 10 });
    expect(p.state).not.toBe('spawning');
  });
});

describe('a pawn that loses its power', () => {
  const target = { x: 0, z: 0 };

  it('drops flat about the edge it stands on, from anywhere in its step, and walks on after', () => {
    for (let ticks = 0; ticks < 40; ticks++) {
      const pawn = new PawnMarch(0, 12, 1, target);
      while (pawn.state === 'spawning') pawn.update(1 / 60, target);
      for (let i = 0; i < 60 + ticks * 3; i++) pawn.update(1 / 60, target);
      const { contactX, contactZ, yaw } = pawn.pose;
      const leans = [Math.abs(pawn.pose.roll)];
      for (let i = 0; i < 30; i++) {
        pawn.rest(1 / 60);
        leans.push(Math.abs(pawn.pose.roll));
      }
      expect(pawn.pose.roll).toBeCloseTo(0);
      expect(leans).toEqual([...leans].sort((a, b) => b - a)); // only ever down
      expect(pawn.pose).toMatchObject({ contactX, contactZ, yaw });
      const { x, z } = pawn.pose;
      pawn.update(1 / 60, target);
      expect(Math.hypot(pawn.pose.x - x, pawn.pose.z - z)).toBeLessThan(0.02); // no jump
      for (let i = 0; i < 300; i++) pawn.update(1 / 60, target);
      expect(pawn.pose.z).toBeLessThan(z - 0.5);
    }
  });
});
