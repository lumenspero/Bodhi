import { describe, expect, it } from 'vitest';
import { ARENA, PLAYER_MOVE } from '../src/game/config';
import { insideArena } from '../src/game/arena';
import { Player, pickClip, pickMove } from '../src/game/player';

describe('pickClip', () => {
  it('idles, or holds the aim pose, when still', () => {
    expect(pickClip(false, { x: 0, z: 0 })).toBe('idle');
    expect(pickClip(true, { x: 0, z: 0 })).toBe('aim_hold');
  });

  it('uses the run clips unarmed and the aim walks aimed', () => {
    expect(pickClip(false, { x: 0, z: 1 })).toBe('run_fwd');
    expect(pickClip(false, { x: 0, z: -1 })).toBe('run_back');
    expect(pickClip(false, { x: 1, z: 0 })).toBe('strafe_right');
    expect(pickClip(true, { x: 0, z: 1 })).toBe('aim_walk_fwd');
    expect(pickClip(true, { x: -1, z: 0 })).toBe('aim_walk_left');
  });
});

describe('Player', () => {
  it('runs forward along its facing at the run clip speed', () => {
    const player = new Player({ x: 0, z: 0 }, 0);
    player.update(1, { x: 0, z: 1 }, false, 0);
    expect(player.position.z).toBeCloseTo(PLAYER_MOVE.clipSpeed.run_fwd ?? 0, 6);
    expect(player.position.x).toBeCloseTo(0, 6);
  });

  it('walks at the aim walk speed while aiming', () => {
    const player = new Player({ x: 0, z: 0 }, 0);
    player.update(1, { x: 0, z: 1 }, true, 0);
    expect(player.position.z).toBeCloseTo(PLAYER_MOVE.clipSpeed.aim_walk_fwd ?? 0, 6);
  });

  it('stays inside the arena', () => {
    const player = new Player({ x: 0, z: 0 }, 0);
    for (let i = 0; i < 1000; i += 1) player.update(0.1, { x: 0, z: 1 }, false, 0);
    expect(insideArena(player.position)).toBe(true);
    expect(player.position.z).toBeLessThanOrEqual(ARENA.halfWidth);
  });

  it('turns with look and keeps move camera-relative', () => {
    const player = new Player({ x: 0, z: 0 }, 0);
    player.update(0, { x: 0, z: 0 }, false, 100);
    expect(player.yaw).toBeCloseTo(-100 * PLAYER_MOVE.lookSensitivity, 6);
  });
});

describe('Player look', () => {
  it('pitches up when the mouse moves up, within limits', () => {
    const player = new Player({ x: 0, z: 0 }, 0);
    player.update(0, { x: 0, z: 0 }, false, 0, -100);
    expect(player.pitch).toBeCloseTo(100 * PLAYER_MOVE.pitchSensitivity, 6);
    player.update(0, { x: 0, z: 0 }, false, 0, -1e6);
    expect(player.pitch).toBe(PLAYER_MOVE.pitchMax);
    player.update(0, { x: 0, z: 0 }, false, 0, 1e6);
    expect(player.pitch).toBe(PLAYER_MOVE.pitchMin);
  });
});

describe('pickMove', () => {
  it('turns the body toward a forward diagonal and plays the forward run', () => {
    const right = pickMove(false, { x: Math.SQRT1_2, z: Math.SQRT1_2 });
    expect(right.clip).toBe('run_fwd');
    expect(right.turn).toBeCloseTo(-Math.PI / 4, 6);
    const left = pickMove(false, { x: -Math.SQRT1_2, z: Math.SQRT1_2 });
    expect(left.turn).toBeCloseTo(Math.PI / 4, 6);
  });

  it('faces away from a back diagonal and plays the back run', () => {
    const backRight = pickMove(false, { x: Math.SQRT1_2, z: -Math.SQRT1_2 });
    expect(backRight.clip).toBe('run_back');
    expect(backRight.turn).toBeCloseTo(Math.PI / 4, 6);
  });

  it('keeps the strafes for pure sideways and faces the reticle while aiming', () => {
    expect(pickMove(false, { x: 1, z: 0 })).toEqual({ clip: 'strafe_right', turn: 0 });
    expect(pickMove(true, { x: Math.SQRT1_2, z: Math.SQRT1_2 }).turn).toBe(0);
  });
});
