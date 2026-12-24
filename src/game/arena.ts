import { ARENA, ENTRANCE } from './config';

export interface Floor {
  x: number;
  z: number;
}

/** Keeps a floor position inside the arena, with the margin from the edge, and out of the gate's rock. */
export function clampToArena(point: Floor): Floor {
  const limit = ARENA.halfWidth - ARENA.margin;
  const x = Math.min(limit, Math.max(-limit, point.x));
  const z = Math.min(limit, Math.max(-limit, point.z));
  const { rock } = ENTRANCE;
  const aside = rock.halfWidth - Math.abs(x);
  const ahead = z - rock.z;
  if (aside <= 0 || ahead <= 0) return { x, z };
  // Out by the shorter way, so he slides along whichever face he walks into.
  return ahead <= aside ? { x, z: rock.z } : { x: Math.sign(x || 1) * rock.halfWidth, z };
}

/** True if a floor position is inside the arena's walkable square. */
export function insideArena(point: Floor): boolean {
  const limit = ARENA.halfWidth - ARENA.margin;
  return Math.abs(point.x) <= limit && Math.abs(point.z) <= limit;
}
