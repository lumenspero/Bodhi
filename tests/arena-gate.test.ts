import { describe, expect, it } from 'vitest';
import { clampToArena } from '../src/game/arena';
import { ENTRANCE } from '../src/game/config';

const { rock } = ENTRANCE;

describe("the gate's rock", () => {
  it('stops him in front of it, and lets him slide along its sides', () => {
    expect(clampToArena({ x: 0.5, z: rock.z + 0.1 })).toEqual({ x: 0.5, z: rock.z });
    expect(clampToArena({ x: -1.95, z: 24 })).toEqual({ x: -rock.halfWidth, z: 24 });
  });

  it('leaves the rest of the front wall open', () => {
    expect(clampToArena({ x: 3, z: 24 })).toEqual({ x: 3, z: 24 });
    expect(clampToArena({ x: 0, z: 20 })).toEqual({ x: 0, z: 20 });
  });
});
