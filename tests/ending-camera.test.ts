import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  EndingCamera,
  placeEnding,
  turnFromWalls,
  type EndingShot,
  type Spot,
} from '../src/camera/ending-camera';
import { OtsRig } from '../src/camera/ots-rig';
import { ARENA, BODHI, ENDING_CAMERA, ENDING_STANCE, ROOM } from '../src/game/config';

const { won, lost } = ENDING_CAMERA;
const seat = BODHI.position;
const deg = (radians: number): number => (radians * 180) / Math.PI;

/** The game's own camera, behind Branch at (x, z). */
function follow(x: number, z: number, yaw = Math.PI): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(35, 16 / 9, 0.1, 100);
  new OtsRig({ root: new THREE.Vector3(x, 0, z), yaw }).apply(camera);
  camera.updateMatrixWorld();
  return camera;
}

const EDGE = ARENA.halfWidth - ARENA.margin;
/** Every ending from all over the floor, walls and corners included, facing every way. */
function everywhere(
  check: (view: EndingCamera, camera: THREE.PerspectiveCamera, at: Spot, shot: EndingShot) => void,
): void {
  for (const shot of [won, lost])
    for (const x of [-EDGE, -14, -8, 0, 6, 9, 20, EDGE])
      for (const z of [-15, 0, 12, 20, EDGE])
        for (let yaw = 0; yaw < 6; yaw += Math.PI / 2) {
          const camera = follow(x, z, yaw);
          check(new EndingCamera(camera, { x, z }, seat, shot), camera, { x, z }, shot);
        }
}

describe('ending camera', () => {
  it('stands behind Branch, across from the seat, when there is room', () => {
    const place = placeEnding({ x: 0, z: 0 }, seat, won);
    expect(deg(place.angle)).toBeCloseTo(0);
    expect(place.back).toBeCloseTo(won.back, 1);
  });

  it('turns aside for a pawn that would hide him, but not for one beyond him', () => {
    const near = placeEnding({ x: 0, z: 0 }, seat, lost, [{ x: 0, z: 1.5 }]);
    expect(Math.abs(deg(near.angle))).toBeGreaterThan(20);
    const beyond = placeEnding({ x: 0, z: 0 }, seat, lost, [{ x: 0, z: -2 }]);
    expect(deg(beyond.angle)).toBeCloseTo(0);
  });

  it('stays in the room the whole way, wherever he is', () => {
    everywhere((view) => {
      for (let t = 0; t < 45; t += 0.2) {
        view.update(0.2);
        expect(Math.abs(view.position.x)).toBeLessThan(ROOM.halfWidth - 0.1);
        expect(Math.abs(view.position.z)).toBeLessThan(ROOM.depth - 0.1);
      }
    });
  });

  it('moves without a jump, and only cuts when it starts', () => {
    everywhere((view, camera, at, shot) => {
      const cut = view.position.distanceTo(camera.position) > 1e-6;
      // With open floor round him it never cuts.
      if (Math.abs(at.x) < 21 && Math.abs(at.z) < 18) expect(cut).toBe(false);
      const last = view.position.clone();
      for (let i = 0; i < 60 * (shot.seconds + 1); i++) {
        view.update(1 / 60);
        expect(view.position.distanceTo(last)).toBeLessThan(0.3);
        last.copy(view.position);
      }
      expect(view.settled).toBe(true);
    });
  });

  it('ends well back from him, with him in the picture', () => {
    everywhere((view, camera, at, shot) => {
      view.update(shot.seconds);
      view.apply(camera);
      camera.updateMatrixWorld();
      expect(Math.hypot(view.position.x - at.x, view.position.z - at.z)).toBeGreaterThan(3);
      const seen = new THREE.Vector3(at.x, shot.focus, at.z).project(camera);
      expect(Math.abs(seen.x)).toBeLessThan(0.8);
      expect(Math.abs(seen.y)).toBeLessThan(0.9);
    });
  });

  it('turns him clear of a wall, and leaves him be in the open', () => {
    const { points } = ENDING_STANCE.lost;
    expect(turnFromWalls({ x: 0, z: 0 }, 1, points, ENDING_STANCE.gap)).toBe(0);
    // At the right wall, facing into the room: he would fall into the wall.
    const turn = turnFromWalls({ x: EDGE, z: 0 }, -Math.PI / 2, points, ENDING_STANCE.gap);
    expect(Math.abs(deg(turn))).toBeGreaterThan(45);
    const yaw = -Math.PI / 2 + turn;
    for (const { x, z } of points)
      expect(EDGE + x * Math.cos(yaw) + z * Math.sin(yaw)).toBeLessThan(ROOM.halfWidth + 0.1);
  });

  it('has Branch and the seat in the picture after a win, even from the entrance', () => {
    for (const [x, z] of [
      [0, 20],
      [0, 0],
      [15, 10],
      [-20, 18],
    ] as const) {
      const camera = follow(x, z);
      const view = new EndingCamera(camera, { x, z }, seat, won);
      view.update(won.seconds);
      view.apply(camera);
      camera.updateMatrixWorld();
      for (const spot of [new THREE.Vector3(x, 1, z), new THREE.Vector3(seat.x, 5, seat.z)]) {
        const seen = spot.project(camera);
        expect(Math.abs(seen.x)).toBeLessThan(0.95);
        expect(Math.abs(seen.y)).toBeLessThan(0.95);
      }
    }
  });
});
