import * as THREE from 'three';
import { ENDING_CAMERA, ROOM } from '../game/config';

/** How one ending is framed (ENDING_CAMERA.lost and .won). */
export interface EndingShot {
  /** How far back from Branch along the floor, in metres, if the room allows it. */
  readonly back: number;
  /** How steeply it looks down at him, in degrees. */
  readonly tilt: number;
  readonly fov: number;
  /** Height of what is looked at: the middle of him, standing or lying. */
  readonly focus: number;
  /** Where he stands in the picture: 0 the middle, 1 the bottom edge. */
  readonly low: number;
  /** How far across it (0 the middle, 1 the edge) he may go to make room for Bodhi's seat. */
  readonly aside: number;
  /**
   * How far aside of the line to Bodhi's seat it may stand, in degrees: past about 55 the seat drops
   * out of the picture.
   */
  readonly widest: number;
  /** How little it minds swinging round to get there: this many degrees weigh as 30 off the seat. */
  readonly swing: number;
  /** Seconds the move takes. */
  readonly seconds: number;
}

/** A point on the floor. */
export interface Spot {
  readonly x: number;
  readonly z: number;
}

/** Where the camera ends up, about Branch: its direction from him (0 is +z), distance and height. */
export interface Place {
  readonly angle: number;
  readonly back: number;
  readonly height: number;
}

const DEG = Math.PI / 180;
const clamp = (value: number, most: number): number => Math.min(most, Math.max(-most, value));
const wrap = (angle: number): number => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Whether the camera may be here: `gap` inside the walls, and clear of the gate. */
function inRoom(x: number, z: number, gap: number): boolean {
  const { gate } = ENDING_CAMERA;
  if (Math.abs(x) > ROOM.halfWidth - gap || Math.abs(z) > ROOM.depth - gap) return false;
  return !(Math.abs(x) < gate.halfWidth && z > ROOM.depth - gate.depth);
}

/**
 * How far the camera can go back from `from` in a direction, up to `want`. Branch himself may stand
 * closer to a wall than the camera may: then it is where the line leaves the room again, or 0 if it
 * never comes clear of the wall.
 */
function roomBehind(from: Spot, angle: number, want: number, gap: number): number {
  let far = 0;
  for (let back = 0.1; back <= want + 1e-6; back += 0.1) {
    if (inRoom(from.x + Math.sin(angle) * back, from.z + Math.cos(angle) * back, gap)) far = back;
    else if (far > 0) break;
  }
  return far;
}

/** Directions tried round Branch, and how fast the room may change with the turn, in metres/radian. */
const RAYS = 180;
const RAY = (Math.PI * 2) / RAYS;
const ROOM_SLOPE = 9;

/**
 * How far back the camera may be in every direction, eased round corners: a corner of the gate
 * would otherwise throw the camera metres forward as it swings past.
 */
function roomAround(from: Spot, want: number): (angle: number) => number {
  const room = Array.from({ length: RAYS }, (_, i) =>
    roomBehind(from, i * RAY, want, ENDING_CAMERA.passGap),
  );
  return (angle) =>
    room.reduce((most, far, i) => {
      return Math.min(most, far + Math.abs(wrap(angle - i * RAY)) * ROOM_SLOPE);
    }, want);
}

/**
 * How far Branch must turn from `yaw` for `points` about his feet to clear the walls: the least
 * that does, or that comes nearest to it.
 */
export function turnFromWalls(at: Spot, yaw: number, points: readonly Spot[], gap: number): number {
  let best = 0;
  let bestCost = Infinity;
  for (let step = 0; step <= 36; step++) {
    for (const turn of [step * 5 * DEG, -step * 5 * DEG]) {
      const sin = Math.sin(yaw + turn);
      const cos = Math.cos(yaw + turn);
      let over = 0;
      for (const { x, z } of points) {
        over = Math.max(
          over,
          Math.abs(at.x + x * cos + z * sin) - (ROOM.halfWidth - gap),
          Math.abs(at.z - x * sin + z * cos) - (ROOM.depth - gap),
        );
      }
      const cost = over * 100 + Math.abs(turn);
      if (cost < bestCost) {
        best = turn;
        bestCost = cost;
      }
    }
  }
  return best;
}

/** How many pawns stand between the camera and Branch, high enough to hide him. */
function hidden(from: Spot, focus: number, place: Place, pawns: readonly Spot[]): number {
  const dx = Math.sin(place.angle);
  const dz = Math.cos(place.angle);
  return pawns.filter((pawn) => {
    const along = (pawn.x - from.x) * dx + (pawn.z - from.z) * dz;
    const aside = Math.abs((pawn.x - from.x) * dz - (pawn.z - from.z) * dx);
    if (along < 0 || along > place.back || aside > ENDING_CAMERA.pawnRadius) return false;
    const line = focus + ((place.height - focus) * along) / place.back;
    return line < ENDING_CAMERA.pawnHeight;
  }).length;
}

/**
 * Picks where to watch Branch from: straight across from `beyond` (Bodhi's seat), so that it is in the
 * picture behind him, or turned aside as far as it takes to have room and a clear view.
 * Further than `widest` is a last resort.
 */
export function placeEnding(
  focus: Spot,
  beyond: Spot,
  shot: Pick<EndingShot, 'back' | 'tilt' | 'focus' | 'widest' | 'swing'>,
  pawns: readonly Spot[] = [],
  /** Where the camera is now, about him: a shorter way there is better. */
  start: number | null = null,
): Place {
  const straight = Math.atan2(focus.x - beyond.x, focus.z - beyond.z);
  // It has to have the room to drift there, too.
  const drift = ENDING_CAMERA.driftDeg * DEG;
  const pass = roomAround(focus, shot.back + 0.1);
  let best: Place | null = null;
  let bestCost = Infinity;
  for (let turn = 0; turn <= 165; turn += 7.5) {
    for (const side of turn === 0 ? [1] : [1, -1]) {
      const angle = straight + side * turn * DEG;
      const clear = roomBehind(focus, angle, shot.back, ENDING_CAMERA.wallGap);
      const back = Math.max(
        0.5,
        Math.min(clear, pass(angle - drift), pass(angle), pass(angle + drift)),
      );
      const place = { angle, back, height: shot.focus + back * Math.tan(shot.tilt * DEG) };
      const wide = Math.max(0, turn - shot.widest);
      const short = shot.back - back;
      // Up against him is worse than any angle.
      const near = Math.max(0, ENDING_CAMERA.nearest - back);
      const cost =
        turn / 30 +
        (start === null ? 0 : Math.abs(wrap(angle - start)) / DEG / shot.swing) +
        wide / 5 +
        short +
        near * 16 +
        hidden(focus, shot.focus, place, pawns) * 3;
      if (cost < bestCost) {
        best = place;
        bestCost = cost;
      }
    }
  }
  return best ?? { angle: straight, back: shot.back, height: shot.focus + shot.back };
}

/** Seconds in which the camera leaves a wall it started in. */
const CLEAR_SECONDS = 0.6;

/** Starts and stops gently (smootherstep). */
function ease(t: number): number {
  const k = Math.min(1, Math.max(0, t));
  return k * k * k * (k * (k * 6 - 15) + 10);
}

/**
 * The camera at the end of a game: from wherever it was, it swings out around Branch to a view of him
 * with the hall behind (`placeEnding`), or cuts there if a wall leaves no way round, then drifts slowly from side to side.
 */
export class EndingCamera {
  readonly position = new THREE.Vector3();
  readonly lookAt = new THREE.Vector3();
  private fov: number;
  private time = 0;
  private readonly focus: THREE.Vector3;
  /** How far it turns from Branch towards Bodhi's seat, so that both are in the picture. */
  private readonly aside: number;
  private readonly from: Place & { look: THREE.Vector3 | null; fov: number };
  private readonly to: Place;
  private readonly room: (angle: number) => number;

  constructor(
    camera: THREE.PerspectiveCamera,
    focus: Spot,
    beyond: Spot,
    private readonly shot: EndingShot,
    pawns: readonly Spot[] = [],
  ) {
    this.focus = new THREE.Vector3(focus.x, shot.focus, focus.z);
    const out = camera.position.clone().sub(this.focus);
    const start = Math.atan2(out.x, out.z);
    this.to = placeEnding(this.focus, beyond, shot, pawns, start);
    const eyeX = this.focus.x + Math.sin(this.to.angle) * this.to.back;
    const eyeZ = this.focus.z + Math.cos(this.to.angle) * this.to.back;
    const seat = wrap(Math.atan2(beyond.x - eyeX, beyond.z - eyeZ) - (this.to.angle + Math.PI));
    const half = Math.atan(Math.tan((shot.fov / 2) * DEG) * camera.aspect);
    const most = half * shot.aside;
    // Where the seat cannot be in the picture anyway, he keeps near the middle of it.
    const seen = Math.abs(seat) - most < half;
    this.aside = clamp(seat / 2, seen ? most : most / 3);
    // The way round that is shorter.
    const turn = wrap(start - this.to.angle);
    const back = Math.hypot(out.x, out.z);
    const look = camera.getWorldDirection(new THREE.Vector3());
    // As far ahead as Branch is, so that turning to him and moving out happen together.
    look.multiplyScalar(Math.max(2, out.length())).add(camera.position);
    this.room = roomAround(this.focus, Math.max(back, shot.back) + 0.1);
    let tight = Infinity;
    for (let k = 0; k <= 1; k += 0.05) tight = Math.min(tight, this.room(this.to.angle + turn * k));
    if (tight < ENDING_CAMERA.swingRoom) {
      // He has his back to a wall: no way round him, so it cuts to the new side and pulls out there.
      const { cutTo } = ENDING_CAMERA;
      this.from = {
        angle: this.to.angle,
        back: this.to.back * cutTo,
        height: shot.focus + (this.to.height - shot.focus) * cutTo,
        look: null,
        fov: shot.fov,
      };
    } else {
      this.from = {
        angle: this.to.angle + turn,
        back,
        height: camera.position.y,
        look,
        fov: camera.fov,
      };
    }
    this.fov = this.from.fov;
    this.update(0);
  }

  /** Whether the move is over (it still drifts). */
  get settled(): boolean {
    return this.time >= this.shot.seconds;
  }

  update(dt: number): void {
    this.time += dt;
    const { from, to, shot } = this;
    const k = ease(this.time / shot.seconds);
    const mix = (a: number, b: number): number => a + (b - a) * k;
    const { driftDeg, driftSeconds } = ENDING_CAMERA;
    const drift = Math.sin(
      (Math.max(0, this.time - shot.seconds * 0.6) / driftSeconds) * Math.PI * 2,
    );
    const angle = mix(from.angle, to.angle) + drift * driftDeg * DEG;
    // Not through the walls or the gate on the way (the follow camera may have started in one).
    const wanted = mix(from.back, to.back);
    const clear = Math.max(0.5, Math.min(wanted, this.room(angle)));
    const back = wanted + (clear - wanted) * ease(this.time / CLEAR_SECONDS);
    this.position.set(
      this.focus.x + Math.sin(angle) * back,
      mix(from.height, to.height),
      this.focus.z + Math.cos(angle) * back,
    );
    // Looks over him, so that he is low in the picture and the hall above him.
    const down = Math.atan2(this.position.y - this.focus.y, back) - shot.low * (shot.fov / 2) * DEG;
    const ahead = angle + this.aside;
    const goal = this.spare.set(
      this.position.x - Math.sin(ahead) * back,
      this.position.y - Math.tan(down) * back,
      this.position.z - Math.cos(ahead) * back,
    );
    this.lookAt.lerpVectors(from.look ?? goal, goal, k);
    this.fov = mix(from.fov, shot.fov);
  }

  private readonly spare = new THREE.Vector3();

  apply(camera: THREE.PerspectiveCamera): void {
    camera.position.copy(this.position);
    camera.lookAt(this.lookAt);
    camera.fov = this.fov;
    camera.updateProjectionMatrix();
  }
}
