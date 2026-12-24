import * as THREE from 'three';
import { EndingCamera, turnFromWalls, type Spot } from '../camera/ending-camera';
import { FreeCam } from '../camera/free-cam';
import { MenuCamera } from '../camera/menu-camera';
import { OtsRig } from '../camera/ots-rig';
import { Controls } from '../input/controls';
import { applyOccluderDither, createOccluderUniforms } from '../fx/occluder-dither';
import { FloatingMenu } from '../ui/floating-menu';
import {
  LOST_OPTIONS,
  MENU_OPTIONS,
  PAUSE_OPTIONS,
  WON_OPTIONS,
  type MenuOption,
} from '../ui/menu-model';
import { CreditsScreen } from '../ui/credits';
import { EndScreen } from '../ui/end-screen';
import type { GameMode, Outcome } from './encounter';
import { loadBranch, type BranchPlayer } from './branch';
import { attachBranchKit } from './branch-kit';
import { Ammo } from './ammo';
import type { BellSet } from './bell';
import { AmmoPips } from '../ui/ammo-pips';
import {
  BODHI,
  BOW,
  BRANCH,
  END_DELAY,
  END_GRADE,
  ENDING_CAMERA,
  ENDING_STANCE,
  OTS_CAMERA,
  SHOT,
} from './config';
import { Player, pickClip } from './player';
import { OCCLUDER_LAYER, type Stage } from './stage';

/**
 * Game modes (§4.1). `paused` is play with the PAUSED banner and the menu up. `pausedFree` is the
 * free cam entered from the pause menu: the banner stays up, and Esc goes back to `paused`. `over`
 * is a finished game: its message and menu come up after a moment (END_DELAY), and `overFree` is the
 * free cam from there.
 */
export type Mode =
  'menu' | 'play' | 'paused' | 'free' | 'pausedFree' | 'credits' | 'over' | 'overFree';

/** How fast the aim fix may change, in radians per second, and its largest size in radians. */
const AIM_FIX_RATE = 4;
const AIM_FIX_LIMIT = 1.2;
/** A hip draw lines the arrow up faster: it only has the last part of the draw to do it in. */
const AIM_FIX_RATE_DRAW = 9;
/** Share of the nock_draw clip after which the hand is on the string and the line can be trusted. */
const DRAW_FIX_FROM = 0.55;

/** Longest life of a puff of Branch's steam (branch-kit STEAM_LIFE), in seconds. */
const STEAM_CLEAR_SECONDS = 1.8;

/** Debug: log each shot's aim and the nearest pawn eye to the console (see `logShot`). */
const SHOT_LOG = false;

/**
 * Owns the game modes: the floating menu, play (the Branch player on the arena with the OTS
 * camera), pause, the free cam from the Camera option, and the credits. Escape pauses, resumes,
 * or returns to the menu, and the touch buttons do the same jobs.
 */
export class Session {
  readonly controls: Controls;
  readonly menu = new FloatingMenu();
  private mode: Mode = 'menu';
  private readonly menuCamera = new MenuCamera();
  private readonly rig = new OtsRig({ root: new THREE.Vector3(), yaw: 0 });
  private readonly rootTarget = new THREE.Vector3();
  private readonly occluder = createOccluderUniforms(
    OTS_CAMERA.occluderRadius,
    OTS_CAMERA.occluderMaxFade,
  );
  private branch: BranchPlayer | null = null;
  private kit: Awaited<ReturnType<typeof attachBranchKit>> | null = null;
  private loading: Promise<void> | null = null;
  private player: Player | null = null;
  private freeCam: FreeCam | null = null;
  /**
   * A shot in progress. Pressing fire draws (from the hip) or nocks (aimed); the arrow is held
   * while fire is held, and letting go plays the release. Letting go mid-draw looses at its end.
   */
  private shot:
    | { phase: 'draw'; seconds: number; letGo: boolean }
    | { phase: 'held' }
    | { phase: 'release'; seconds: number; total: number }
    | null = null;
  /** Where the reticle points in the world: the arrows fly here. */
  private readonly aimTarget = new THREE.Vector3();
  private readonly aimRay = new THREE.Vector3();
  /** An arrow is on the string (or just loosed), pointing where the reticle does. */
  private arrowDrawn = false;
  private lockLostAt = -Infinity;
  /** How much of the look pitch the spine takes: 1 aiming or shooting, 0 running free. */
  private aimBend = 0;
  /** The bow is on Branch's back (stowed to run), not in his hand. */
  private bowStored = false;
  /** Equip or unequip playing on the upper body, with the seconds left. */
  private bowChange: { kind: 'equip' | 'unequip'; seconds: number } | null = null;
  /** Seconds since Branch last aimed or fired: the bow is stowed when this reaches `BOW.stowAfterSeconds`. */
  private bowIdle = 0;
  /** Fire was pressed while the bow was away: the shot starts once it is in hand. */
  private pendingFire = false;
  /**
   * Extra body turn while aiming, in radians: the aim pose holds the bow side-on, so the body
   * turns until the shaft points at the reticle. It eases out with the aim bend.
   */
  private aimYaw = 0;
  /** Extra spine tilt beyond the look pitch, kept the same way: the aim pose holds the arrow low. */
  private aimPitchFix = 0;
  private readonly nock = new THREE.Vector3();
  private readonly grip = new THREE.Vector3();
  /** Where Credits goes back to: the main menu, or the pause menu. */
  private creditsReturn: 'menu' | 'paused' = 'menu';
  /** The game being played, for Retry. */
  private gameMode: GameMode = 'volley';
  /** How the last game ended, seconds since, and until its message shows (0 once it has). */
  private ending: {
    outcome: Outcome;
    since: number;
    wait: number;
    camera: EndingCamera;
    /** His facing at the end, and how far he turns from it to keep clear of a wall. */
    yaw: number;
    turn: number;
    turnSeconds: number;
  } | null = null;
  /** How far the picture has drained (Game Over), 0 to 1. */
  private grade = 0;
  /** What could stand in the way of the camera at the end (the pawns). */
  private crowd: () => readonly Spot[] = () => [];
  private readonly endScreen = new EndScreen();
  private onBeginGame: (mode: GameMode | null) => void = () => undefined;
  private readonly credits: CreditsScreen;
  private readonly reticle: HTMLDivElement;
  /** Branch's five arrows and their magical refill. */
  private readonly ammo = new Ammo();
  /** Arrow pips beside the reticle in the aim camera. */
  private readonly pips = new AmmoPips();
  /** The bells, once loaded: arrows ring them. */
  private bells: BellSet | null = null;
  private slowAt: ((point: THREE.Vector3) => number) | null = null;
  /** Other things an arrow can hit (the pawns' eyes); true stops the arrow. */
  private arrowTargets: ((from: THREE.Vector3, to: THREE.Vector3) => boolean) | null = null;
  /** How far along the reticle's ray something blocks it (pawns), at most `max`. */
  private aimReach: ((origin: THREE.Vector3, dir: THREE.Vector3, max: number) => number) | null =
    null;
  /** Debug: the nearest pawn eye to a line, for the shot log (set by the game). */
  private eyeProbe:
    | ((origin: THREE.Vector3, dir: THREE.Vector3, out: THREE.Vector3) => { radius: number } | null)
    | null = null;
  private readonly probeEye = new THREE.Vector3();
  private readonly probeDir = new THREE.Vector3();
  private readonly feet = new THREE.Vector3();

  constructor(
    private readonly stage: Stage,
    private readonly canvas: HTMLElement,
  ) {
    this.controls = new Controls(canvas);
    this.menu.onSelect((option) => this.pick(option));
    this.credits = new CreditsScreen(() => this.escape());
    this.reticle = this.buildReticle();
    window.addEventListener('keydown', (event) => {
      // Esc while the mouse is captured releases it first; that arrives as a lost lock, below.
      if (event.key === 'Escape' && performance.now() - this.lockLostAt > 250) this.escape();
    });
    this.controls.onLockLost(() => {
      this.lockLostAt = performance.now();
      if (this.mode === 'play' || this.mode === 'pausedFree') this.setMode('paused');
      else if (this.mode === 'overFree') this.setMode('over');
      else if (this.mode === 'free') this.setMode('menu');
    });
    if (window.matchMedia('(pointer: coarse)').matches) this.buildTouchButtons();
    this.setMode('menu');
  }

  /**
   * Called as a game begins (with its mode), and with null when one is left for the menu: the world
   * goes back to how a game starts.
   */
  onBegin(listener: (mode: GameMode | null) => void): void {
    this.onBeginGame = listener;
  }

  /** Tells the camera at the end where the pawns are. */
  setCrowd(crowd: () => readonly Spot[]): void {
    this.crowd = crowd;
  }

  /**
   * The game is over: Branch falls or celebrates while the camera pulls back from him, then the
   * message and its menu come up.
   */
  finish(outcome: Outcome): void {
    const { won } = outcome;
    // Near a wall he turns on the spot, so that he does not fall or swing the bow into it.
    const yaw = this.branch?.root.rotation.y ?? 0;
    const stance = won ? ENDING_STANCE.won : ENDING_STANCE.lost;
    const turn = turnFromWalls(this.rootTarget, yaw, stance.points, ENDING_STANCE.gap);
    this.ending = {
      outcome,
      since: 0,
      wait: won ? END_DELAY.won : END_DELAY.lost,
      camera: this.endingCamera(won, yaw + turn),
      yaw,
      turn,
      turnSeconds: stance.seconds,
    };
    this.endScreen.set(outcome);
    this.shot = null;
    this.pendingFire = false;
    this.bowChange = null;
    this.occluder.amount.value = 0;
    document.body.dataset.aim = 'false';
    this.kit?.recall();
    this.branch?.playOnce(outcome.won ? 'victory' : 'death_back', 0.15);
    this.branch?.setPace(1);
    this.setMode('over');
  }

  private endingCamera(won: boolean, facing: number): EndingCamera {
    const { x, z } = this.rootTarget;
    // He falls backward, so that is where to look.
    const fallen = won ? 0 : ENDING_CAMERA.fallen;
    const focus = { x: x - Math.sin(facing) * fallen, z: z - Math.cos(facing) * fallen };
    const shot = won ? ENDING_CAMERA.won : ENDING_CAMERA.lost;
    return new EndingCamera(this.stage.camera, focus, BODHI.position, shot, this.crowd());
  }

  /** Whether game time stands still: paused, or anywhere reached from the pause menu. */
  get frozen(): boolean {
    return (
      this.mode === 'paused' ||
      this.mode === 'pausedFree' ||
      (this.mode === 'credits' && this.creditsReturn === 'paused')
    );
  }

  /** Whether there is a game in the room, running, paused or just ended. */
  private get inGame(): boolean {
    return this.frozen || this.mode === 'play' || this.mode === 'over' || this.mode === 'overFree';
  }

  /**
   * Where Bodhi looks (world space, written to `out`): Branch's head while playing, otherwise the
   * camera, so the menu and the free cam are watched too.
   */
  gazeTarget(out: THREE.Vector3): THREE.Vector3 {
    if (this.inGame && this.player) {
      return out.set(this.player.position.x, BRANCH.height * 0.85, this.player.position.z);
    }
    return out.copy(this.stage.camera.position);
  }

  /**
   * Where Bodhi's attacks aim (the player's feet, world space, written to `out`): Branch while
   * playing, otherwise the camera's spot on the floor, so attacks can be watched from the menu.
   */
  attackTarget(out: THREE.Vector3, floorY: number): THREE.Vector3 {
    if (this.inGame && this.player) {
      return out.set(this.player.position.x, floorY, this.player.position.z);
    }
    const camera = this.stage.camera.position;
    return out.set(camera.x, floorY, camera.z);
  }

  /** The reticle's direction (unit) while Branch has an arrow drawn on it, from the camera; or null. */
  get drawnAim(): THREE.Vector3 | null {
    return this.mode === 'play' && this.arrowDrawn ? this.aimRay : null;
  }

  /**
   * Where the floor slows Branch: a factor at a floor point (1 free, lower in Bodhi's sludge).
   * Set by the game once the attacks exist.
   */
  setSlowField(slowAt: ((point: THREE.Vector3) => number) | null): void {
    this.slowAt = slowAt;
  }

  /**
   * Sets what the reticle's ray can stop on before the floor (pawns): the arrows fly to that point,
   * so they converge on what the reticle covers.
   */
  setAimReach(
    reach: ((origin: THREE.Vector3, dir: THREE.Vector3, max: number) => number) | null,
  ): void {
    this.aimReach = reach;
  }

  /** Debug: lets the shot log find the nearest pawn eye. */
  setEyeProbe(
    probe:
      | ((
          origin: THREE.Vector3,
          dir: THREE.Vector3,
          out: THREE.Vector3,
        ) => { radius: number } | null)
      | null,
  ): void {
    this.eyeProbe = probe;
  }

  /**
   * Debug (temporary): logs a shot as it leaves the bow: the camera, the aim point and the nock,
   * and for the pawn eye nearest the reticle line, how far the reticle line and the arrow's line
   * (nock to aim point) pass from its centre, against its hit radius.
   */
  private logShot(): void {
    const camera = this.stage.camera;
    const f = (v: THREE.Vector3): string =>
      `(${v.x.toFixed(2)}, ${v.y.toFixed(2)}, ${v.z.toFixed(2)})`;
    const camDir = camera.getWorldDirection(new THREE.Vector3());
    const aimDist = this.aimTarget.distanceTo(camera.position);
    let line = `shot: camera ${f(camera.position)} dir ${f(camDir)}, aim ${f(this.aimTarget)} at ${aimDist.toFixed(2)} m, nock ${f(this.nock)}`;
    const eye = this.eyeProbe?.(camera.position, camDir, this.probeEye);
    if (eye) {
      const offLine = (origin: THREE.Vector3, dir: THREE.Vector3): number => {
        const d = this.probeEye.clone().sub(origin);
        return d.addScaledVector(dir, -d.dot(dir)).length();
      };
      const arrowDir = this.probeDir.subVectors(this.aimTarget, this.nock).normalize();
      const side = new THREE.Vector3().crossVectors(camDir, new THREE.Vector3(0, 1, 0)).normalize();
      const toEye = this.probeEye.clone().sub(this.aimTarget);
      line +=
        `\n  eye ${f(this.probeEye)} r ${eye.radius.toFixed(2)}: reticle line misses by ` +
        `${offLine(camera.position, camDir).toFixed(3)} m, arrow line by ` +
        `${offLine(this.nock, arrowDir).toFixed(3)} m; eye is ${toEye.dot(side).toFixed(3)} m ` +
        `right of the aim point, ${toEye.y.toFixed(3)} m above`;
    }
    console.info(line);
  }

  /** Sets what else a flying arrow is tested against each step (besides the bells). */
  setArrowTargets(test: ((from: THREE.Vector3, to: THREE.Vector3) => boolean) | null): void {
    this.arrowTargets = test;
  }

  /** Gives the session the bells to test arrows against (they load apart from the game). */
  setBells(bells: BellSet | null): void {
    this.bells = bells;
  }

  /** The mode name, for tests and the debug line. */
  get currentMode(): Mode {
    return this.mode;
  }

  update(dt: number): void {
    const input = this.controls.snapshot();
    this.updateGrade(dt);
    if (this.mode === 'menu') {
      this.menuCamera.update(dt);
      this.menuCamera.apply(this.stage.camera);
      return;
    }
    if (this.mode === 'credits') return;
    if (this.mode === 'paused') {
      // Frozen, seen from the follow camera (also after coming back from the paused free cam).
      this.rig.apply(this.stage.camera);
      return;
    }
    if (this.mode === 'over' || this.mode === 'overFree') this.updateEnding(dt, input.fire);
    if (this.mode === 'free' || this.mode === 'pausedFree' || this.mode === 'overFree') {
      this.freeCam?.update(dt, input);
      this.freeCam?.apply(this.stage.camera);
      return;
    }
    if (this.mode !== 'play' || !this.player || !this.branch) return;
    const { player, branch } = this;
    // The bow: it goes on the back (unequip) after `BOW.stowAfterSeconds` without aiming or
    // firing, and stays there until Branch aims or fires, when he draws it (equip). Both play on
    // the upper body only, so the legs keep moving.
    // Out of arrows, fire does nothing until the quiver refills.
    if (input.fire && this.ammo.count > 0) this.pendingFire = true;
    if (input.aiming || input.fire || this.pendingFire || this.shot) this.bowIdle = 0;
    else this.bowIdle += dt;
    if (this.bowChange) {
      this.bowChange.seconds -= dt;
      if (this.bowChange.seconds <= 0) {
        this.bowStored = this.bowChange.kind === 'unequip';
        this.bowChange = null;
        branch.endUpper();
      }
    } else if (!this.bowStored && this.bowIdle >= BOW.stowAfterSeconds) {
      this.bowChange = { kind: 'unequip', seconds: branch.playUpperOnce('unequip_bow') };
    } else if (this.bowStored && (input.aiming || this.pendingFire)) {
      this.bowChange = { kind: 'equip', seconds: branch.playUpperOnce('equip_bow') };
    }
    this.kit?.setBowStored(this.bowStored);
    // Arrows come back over time; the quiver and the pips pop the returning ones in.
    const back = this.ammo.update(dt);
    if (back.length > 0) {
      this.kit?.respawn(back.length);
      this.pips.respawn(back);
    }
    this.kit?.setAmmo(this.ammo.count);
    const bowReady = !this.bowStored && !this.bowChange;

    // The shot: a held arrow puts Branch in the aim pose, at aim-walk speed.
    // A press made during the last shot counted the arrow still on the string, so check again
    // now: with the quiver empty, the queued shot is dropped instead of drawing an empty bow.
    if (this.pendingFire && !this.shot && this.ammo.count === 0) this.pendingFire = false;
    if (this.pendingFire && bowReady && !this.shot) {
      this.pendingFire = false;
      this.shot = input.aiming
        ? { phase: 'held' }
        : {
            phase: 'draw',
            seconds: branch.playUpperOnce('nock_draw', 0.1, SHOT.drawSpeed),
            letGo: !input.fireHeld,
          };
    }
    // The draw and the release play on the upper body only: the legs keep the aim walk (or the
    // aim stance when standing), so Branch can shoot while moving without sliding at run speed.
    const release = (): { phase: 'release'; seconds: number; total: number } => {
      const total = branch.playUpperOnce('release');
      return { phase: 'release', seconds: total, total };
    };
    if (this.shot?.phase === 'draw') {
      this.shot.seconds -= dt;
      if (!input.fireHeld) this.shot.letGo = true;
      if (this.shot.seconds <= 0) {
        if (this.shot.letGo) this.shot = release();
        else {
          // Held from the hip: the upper body rejoins the aim clips, as when aiming with RMB.
          this.shot = { phase: 'held' };
          branch.endUpper(0.1);
        }
      }
    } else if (this.shot?.phase === 'held') {
      if (!input.fireHeld) this.shot = release();
    } else if (this.shot?.phase === 'release') {
      this.shot.seconds -= dt;
      // A shot already queued takes over once the arrow is well away; the rest of the clip is
      // only follow-through. Otherwise the release plays out.
      const played = this.shot.total - this.shot.seconds;
      const chain =
        this.pendingFire && this.ammo.count > 0 && played >= this.shot.total * SHOT.chainFrom;
      if (this.shot.seconds <= 0 || chain) {
        this.shot = null;
        branch.endUpper(chain ? SHOT.chainFade : SHOT.recoverFade);
      }
    }
    const aimPose = input.aiming || this.shot?.phase === 'held';
    // Any shot moves like aiming does: aim-walk speed and clips, the body facing the reticle.
    const aimMove = aimPose || this.shot !== null;
    this.arrowDrawn = aimMove && bowReady && (this.ammo.count > 0 || this.shot !== null);

    const pace = this.slowAt
      ? this.slowAt(this.feet.set(player.position.x, 0, player.position.z))
      : 1;
    player.update(dt, input.move, aimMove, input.look.dx, input.look.dy, pace);
    branch.root.position.set(player.position.x, 0, player.position.z);
    branch.root.rotation.y = player.bodyYaw + this.aimYaw * this.aimBend;
    branch.play(pickClip(aimMove, input.move));
    branch.setPace(pace);
    branch.mixer.update(dt);
    // The reticle's world point: along the camera's view, stopped by the floor or the first thing
    // in the way (a pawn), 80 m at most. The bow sits left of the camera, so aiming past the target
    // would land the arrow to its left.
    const camera = this.stage.camera;
    camera.getWorldDirection(this.aimRay);
    const floorReach =
      this.aimRay.y < -1e-3 ? Math.min(80, -camera.position.y / this.aimRay.y) : 80;
    const reach = this.aimReach
      ? this.aimReach(camera.position, this.aimRay, floorReach)
      : floorReach;
    this.aimTarget.copy(camera.position).addScaledVector(this.aimRay, reach);

    // Aim up and down with the spine, eased so the bow does not snap when aim starts or ends.
    const bendGoal = aimPose || this.shot !== null ? 1 : 0;
    this.aimBend += (bendGoal - this.aimBend) * (1 - Math.exp(-10 * dt));
    const targetYaw = Math.atan2(
      this.aimTarget.x - branch.root.position.x,
      this.aimTarget.z - branch.root.position.z,
    );
    branch.applyAimPitch(player.pitch + this.aimPitchFix, this.aimBend, targetYaw);
    // Then close the loop: turn and tilt until the held arrow points at the reticle. The fix is
    // kept from frame to frame and only adjusted while an arrow is drawn (aiming, or holding one).
    // During the draw, the release and equip the hands move away from the line, so the fix holds
    // still instead of chasing them; and each frame's change is capped, so it never jumps.
    // A hip draw (Space) does it too once the hand is on the string, so a shot fired while moving
    // lines up with the reticle before it is loosed, not only an aimed one.
    const drawing =
      this.shot?.phase === 'draw' &&
      branch.clipName === 'nock_draw' &&
      branch.progress >= DRAW_FIX_FROM;
    const drawn =
      !this.bowChange &&
      ((aimPose && (this.shot === null || this.shot.phase === 'held')) || drawing);
    if (drawn && this.aimBend > 0.9) {
      const maxStep = (drawing ? AIM_FIX_RATE_DRAW : AIM_FIX_RATE) * dt;
      for (let pass = 0; pass < 2; pass++) {
        const error = this.shaftError();
        if (error === null) break;
        const turn = THREE.MathUtils.clamp(error.yaw, -maxStep, maxStep);
        const tilt = THREE.MathUtils.clamp(error.pitch, -maxStep, maxStep);
        this.aimYaw = THREE.MathUtils.clamp(this.aimYaw + turn, -AIM_FIX_LIMIT, AIM_FIX_LIMIT);
        this.aimPitchFix = THREE.MathUtils.clamp(
          this.aimPitchFix + tilt,
          -AIM_FIX_LIMIT,
          AIM_FIX_LIMIT,
        );
        branch.root.rotation.y = player.bodyYaw + this.aimYaw * this.aimBend;
        branch.root.updateMatrixWorld(true);
        branch.applyAimPitch(tilt, this.aimBend, error.shaftYaw);
      }
    } else if (this.aimBend <= 0.01) {
      this.aimYaw = 0;
      this.aimPitchFix = 0;
    }
    this.kit?.update(dt);

    this.rootTarget.set(player.position.x, 0, player.position.z);
    this.rig.setState(input.aiming ? 'ots_aim' : 'ots_follow');
    this.rig.update(dt, { root: this.rootTarget, yaw: player.yaw, pitch: player.pitch });
    this.rig.apply(this.stage.camera);
    // The dither is on only in aim, switched instantly (M4.2).
    this.occluder.amount.value = input.aiming ? 1 : 0;
    document.body.dataset.aim = String(input.aiming);
    this.pips.set(this.ammo.count, input.aiming);
    this.occluder.cam.value.copy(this.stage.camera.position);
    this.occluder.look.value.set(this.rig.lookAt.x, this.rig.lookAt.y, this.rig.lookAt.z);
  }

  /** After a game: Branch's fall or celebration plays out, then the message and its menu show. */
  private updateEnding(dt: number, skip: boolean): void {
    const { ending } = this;
    if (!ending) return;
    this.branch?.mixer.update(dt);
    this.kit?.update(dt);
    if (this.mode === 'over') {
      ending.camera.update(dt);
      ending.camera.apply(this.stage.camera);
    }
    ending.since += dt;
    if (this.branch && ending.turn !== 0) {
      const turned = THREE.MathUtils.smoothstep(ending.since, 0, ending.turnSeconds);
      this.branch.root.rotation.y = ending.yaw + ending.turn * turned;
    }
    if (ending.wait <= 0) return;
    ending.wait = skip && ending.since > END_DELAY.skipFrom ? 0 : ending.wait - dt;
    if (ending.wait <= 0) this.setMode(this.mode);
  }

  /** Game Over drains the picture; the free cam from there, and everything else, has its colours. */
  private updateGrade(dt: number): void {
    const goal = this.mode === 'over' && this.ending?.outcome.won === false ? 1 : 0;
    const step = dt / END_GRADE.seconds;
    // It comes slowly and goes at once: a new game starts in full colour.
    this.grade = goal === 0 ? 0 : Math.min(1, this.grade + step);
    this.stage.setGrade(this.grade * this.grade * (3 - 2 * this.grade), performance.now() / 1000);
  }

  /**
   * How far the arrow line must turn (yaw, positive left) and tilt up (pitch) to point at the
   * reticle, in radians, and the shaft's own facing. The line is the held arrow's, nock to rest.
   */
  private shaftError(): { yaw: number; pitch: number; shaftYaw: number } | null {
    // The held arrow's own line: nock (draw hand) to the arrow rest on the bow.
    if (!this.kit?.shaft(this.nock, this.grip)) return null;
    const sx = this.grip.x - this.nock.x;
    const sy = this.grip.y - this.nock.y;
    const sz = this.grip.z - this.nock.z;
    const tx = this.aimTarget.x - this.nock.x;
    const ty = this.aimTarget.y - this.nock.y;
    const tz = this.aimTarget.z - this.nock.z;
    const shaftYaw = Math.atan2(sx, sz);
    const yaw = Math.atan2(
      Math.sin(Math.atan2(tx, tz) - shaftYaw),
      Math.cos(Math.atan2(tx, tz) - shaftYaw),
    );
    const pitch = Math.atan2(ty, Math.hypot(tx, tz)) - Math.atan2(sy, Math.hypot(sx, sz));
    return { yaw, pitch, shaftYaw };
  }

  private setMode(mode: Mode): void {
    this.mode = mode;
    document.body.dataset.mode = mode;
    const ended = mode === 'over' && this.ending !== null && this.ending.wait <= 0;
    const hasMenu = mode === 'menu' || mode === 'paused' || ended;
    if (mode === 'menu') this.menu.setOptions(MENU_OPTIONS);
    if (mode === 'paused') this.menu.setOptions(PAUSE_OPTIONS);
    if (ended) this.menu.setOptions(this.ending?.outcome.won ? WON_OPTIONS : LOST_OPTIONS);
    this.endScreen.show(ended);
    this.menu.show(hasMenu);
    this.menu.setPaused(mode === 'paused' || mode === 'pausedFree');
    this.credits.show(mode === 'credits');
    this.canvas.style.cursor = hasMenu ? 'default' : 'none';
    this.reticle.classList.toggle('on', mode === 'play');
    if (mode !== 'play') this.pips.set(this.ammo.count, false);
    // Until the message shows, fire is still heard: it skips to it.
    const ending = mode === 'over' && !ended;
    this.controls.setCapture(
      ending || mode === 'play' || mode === 'free' || mode === 'pausedFree' || mode === 'overFree',
    );
  }

  private escape(): void {
    if (this.mode === 'play' || this.mode === 'pausedFree') this.setMode('paused');
    else if (this.mode === 'paused') this.setMode('play');
    else if (this.mode === 'overFree') this.setMode('over');
    else if (this.mode === 'free') this.setMode('menu');
    else if (this.mode === 'credits') this.setMode(this.creditsReturn);
  }

  private pick(option: MenuOption): void {
    if (option === 'resume') {
      this.setMode('play');
    } else if (option === 'volley' || option === 'endless') {
      void this.startGame(option);
    } else if (option === 'retry' || option === 'again') {
      void this.startGame(this.gameMode);
    } else if (option === 'quit' || option === 'home') {
      this.leaveGame();
    } else if (option === 'camera') {
      this.startFree();
    } else {
      this.creditsReturn = this.mode === 'paused' ? 'paused' : 'menu';
      this.setMode('credits');
    }
  }

  /** Loads Branch and his kit, once. He stays hidden until play starts. */
  preload(): Promise<void> {
    this.loading ??= this.loadBodyAndKit();
    return this.loading;
  }

  /** Draws the whole scene once with Branch in it, so starting play has nothing left to prepare. */
  prepare(): void {
    const root = this.branch?.root;
    const shown = root?.visible ?? false;
    if (root) root.visible = true;
    this.stage.steamVisible = true;
    this.stage.renderAll();
    if (root) root.visible = shown;
    this.stage.steamVisible = shown;
  }

  /** Starts a game from the beginning: Branch at the entrance, everything whole and still. */
  private async startGame(mode: GameMode): Promise<void> {
    this.gameMode = mode;
    this.setMode('play');
    this.freeCam = null;
    await this.preload();
    if (this.mode !== 'play' || !this.branch) return;
    this.onBeginGame(mode);
    this.resetBranch(this.branch);
    this.branch.root.visible = true;
    this.player = new Player();
    this.stage.steamVisible = true;
    this.rootTarget.set(this.player.position.x, 0, this.player.position.z);
    this.branch.root.position.copy(this.rootTarget);
    this.branch.root.rotation.y = this.player.bodyYaw;
    this.branch.root.updateMatrixWorld(true);
    // Lets the steam from where he last stood die away before he is seen.
    for (let t = 0; t < STEAM_CLEAR_SECONDS; t += 0.1) this.kit?.update(0.1);
    this.rig.setState('ots_follow');
    this.rig.snap({ root: this.rootTarget, yaw: this.player.yaw });
  }

  /** Back to the main menu, leaving no trace of the game. */
  private leaveGame(): void {
    this.onBeginGame(null);
    if (this.branch) {
      this.resetBranch(this.branch);
      this.branch.root.visible = false;
      this.stage.steamVisible = false;
    }
    this.player = null;
    this.freeCam = null;
    this.setMode('menu');
  }

  /** Branch as a game starts: standing, bow in hand, quiver full, nothing half done. */
  private resetBranch(branch: BranchPlayer): void {
    this.ending = null;
    this.shot = null;
    this.arrowDrawn = false;
    this.pendingFire = false;
    this.bowChange = null;
    this.bowStored = false;
    this.bowIdle = 0;
    this.aimBend = 0;
    this.aimYaw = 0;
    this.aimPitchFix = 0;
    this.ammo.reset();
    this.kit?.recall();
    this.kit?.setBowStored(false);
    this.kit?.setAmmo(this.ammo.count);
    branch.endUpper(0.01);
    branch.play('idle', 0.01);
    branch.mixer.update(0.05);
  }

  private async loadBodyAndKit(): Promise<void> {
    const branch = await loadBranch();
    this.branch = branch;
    branch.root.visible = false;
    this.stage.scene.add(branch.root);
    this.kit = await attachBranchKit(
      { scene: this.stage.scene, renderer: this.stage.renderer, camera: this.stage.camera },
      branch,
      this.aimTarget,
    );
    // An arrow is spent when it leaves the bow.
    this.kit.onLaunch(() => {
      this.ammo.spend();
      if (SHOT_LOG) this.logShot();
    });
    // A flying arrow rings a bell it hits, or strikes a pawn's eye, and stops there.
    this.kit.onArrowStep(
      (from, to) =>
        (this.bells?.hit(from, to) ?? false) || (this.arrowTargets?.(from, to) ?? false),
    );
    // The aim dither covers the whole figure, kit included, as in the debug page; and Branch
    // and his kit hide the steam behind them in the steam pass (Stage).
    const dithered = new Set<THREE.Material>();
    branch.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.layers.enable(OCCLUDER_LAYER);
      for (const material of Array.isArray(obj.material) ? obj.material : [obj.material]) {
        if (material instanceof THREE.MeshStandardMaterial && !dithered.has(material)) {
          dithered.add(material);
          applyOccluderDither(material, this.occluder);
        }
      }
    });
  }

  /** The free cam starts where the view is: the menu's, the follow camera's (paused), or the ending's. */
  private startFree(): void {
    if (this.mode === 'paused' || this.mode === 'over') {
      const from = this.mode === 'over' ? (this.ending?.camera ?? this.rig) : this.rig;
      this.freeCam = FreeCam.fromLookAt(from.position, from.lookAt);
      this.setMode(this.mode === 'over' ? 'overFree' : 'pausedFree');
      return;
    }
    this.freeCam = FreeCam.fromLookAt(this.menuCamera.position, this.menuCamera.lookAt);
    this.setMode('free');
  }

  /** A small green cross at the screen centre, where the arrows fly. */
  private buildReticle(): HTMLDivElement {
    const style = document.createElement('style');
    style.textContent = `
.reticle { position: fixed; left: 50%; top: 50%; width: 18px; height: 18px; margin: -9px 0 0 -9px;
  display: none; pointer-events: none; z-index: 8; }
.reticle.on { display: block; }
.reticle::before, .reticle::after { content: ''; position: absolute; background: rgba(125, 255, 176, 0.8);
  box-shadow: 0 0 4px rgba(61, 255, 136, 0.5); }
.reticle::before { left: 8px; top: 0; width: 2px; height: 18px; }
.reticle::after { left: 0; top: 8px; width: 18px; height: 2px; }
body[data-aim='true'] .reticle { transform: scale(0.7); }`;
    document.head.append(style);
    const div = document.createElement('div');
    div.className = 'reticle';
    document.body.append(div);
    return div;
  }

  private buildTouchButtons(): void {
    const style = document.createElement('style');
    style.textContent = `
.touch-buttons { position: fixed; left: 16px; bottom: 16px; display: flex; gap: 12px; z-index: 11; }
.touch-buttons button { font: 600 14px system-ui, sans-serif; padding: 12px 18px; color: #bdf5d2;
  background: rgba(4, 10, 6, 0.55); border: 1px solid rgba(61, 255, 136, 0.55); touch-action: none; }
.touch-buttons button[aria-pressed='true'] { color: #0a120d; background: #7dffb0; }
.touch-pause { position: fixed; right: 16px; top: 16px; z-index: 11; padding: 10px 14px; color: #bdf5d2;
  background: rgba(4, 10, 6, 0.55); border: 1px solid rgba(61, 255, 136, 0.55); touch-action: none; }`;
    document.head.append(style);
    const row = document.createElement('div');
    row.className = 'touch-buttons';
    const aim = document.createElement('button');
    aim.type = 'button';
    aim.textContent = 'AIM';
    aim.addEventListener('click', () => {
      this.controls.toggleAim();
      aim.setAttribute('aria-pressed', String(!aim.getAttribute('aria-pressed')?.includes('true')));
    });
    aim.setAttribute('aria-pressed', 'false');
    const fire = document.createElement('button');
    fire.type = 'button';
    fire.textContent = 'FIRE';
    // Hold FIRE to draw; letting go looses the arrow.
    fire.addEventListener('pointerdown', () => this.controls.setTouchFire(true));
    for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
      fire.addEventListener(type, () => this.controls.setTouchFire(false));
    }
    row.append(aim, fire);
    const pause = document.createElement('button');
    pause.type = 'button';
    pause.className = 'touch-pause';
    pause.textContent = 'II';
    pause.addEventListener('click', () => this.escape());
    document.body.append(row, pause);
  }
}
