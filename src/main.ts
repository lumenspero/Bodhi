// import { describeBuild } from './core/app'; // used by the quieted load log below
import { detectDeviceHints } from './core/device';
import { nextFrames, runLoad } from './core/loading';
import { startLoop, type LoopHandlers } from './core/loop';
import { bindResize } from './core/renderer';
import { QUALITY_PROFILES, pickTier } from './core/quality';
import { setBodyTime } from './fx/body-shading';
import { setEyeTime } from './fx/eye-material';
import { EyeController } from './fx/eye-state';
// buildTuningItems is kept in debug/bindings.ts; the main scene menu is trimmed (see below).
import { performanceItems } from './debug/bindings';
import { mountDebugPanel } from './debug/panel';
import { TuningMenu } from './debug/tuning';
import { LoadingScreen } from './ui/loading-screen';
import { loadFigure } from './game/figure';
import type { BodhiBody } from './actors/bodhi-body';
import { BodhiArmRig } from './actors/bodhi-arm-rig';
import { BodhiArms } from './actors/bodhi-arms';
import { addBlock, type BlockDriver } from './actors/bodhi-block';
import { ARM_COUNT } from './game/figure-urls';
import { attackItems } from './debug/attack-items';
import { dissolveItems } from './debug/dissolve-items';
import { applyDissolve } from './fx/dissolve';
import { BodhiAttacks } from './game/bodhi-attacks';
import { PawnField } from './game/pawn-field';
import { BodhiRevival } from './game/bodhi-revival';
import { BodhiTargets } from './game/bodhi-targets';
import { BellStun } from './game/bell-stun';
import { AttackPlanner, EyeDirector, pawnOffsets, pressureAfter } from './game/director';
import { Encounter } from './game/encounter';
import { FaceGuard, clearOf } from './game/face-guard';
import { tremble } from './actors/shudder';
import { Stage } from './game/stage';
import { Session } from './game/session';
import { DynamicResolution } from './core/dynamic-resolution';
import { loadEntrance } from './game/entrance';
import { loadBackdrop } from './game/backdrop';
import { BodhiGaze } from './fx/gaze';
import { loadBells, type BellSet } from './game/bell';
import { playBellRing } from './audio/bell-sound';
import * as THREE from 'three';
import {
  BELL_STUN,
  BODHI,
  DEBUG_PANEL,
  ENCOUNTER,
  FACE_GUARD,
  PAWN_MARCH,
  ROOM,
} from './game/config';

const host = document.querySelector<HTMLElement>('#app');
if (host) {
  const loading = new LoadingScreen();
  /** False until the loading screen lifts. */
  let ready = false;
  const profile = QUALITY_PROFILES[pickTier(detectDeviceHints())];
  const canvas = document.createElement('canvas');
  canvas.style.width = '100%';
  canvas.style.height = '100%';
  canvas.style.display = 'block';
  host.append(canvas);

  const stage = new Stage(canvas, profile);
  bindResize(stage.renderer, canvas, (width, height) => stage.resize(width, height));

  const session = new Session(stage, canvas);
  let figureRoot: THREE.Group | null = null;
  let bodhiBody: BodhiBody | null = null;
  let eyes: EyeController | null = null;
  let bellSet: BellSet | null = null;
  /** A rung bell stops Bodhi, his arms and the pawns for a moment. */
  const stun = new BellStun();
  const figureHome = new THREE.Vector3();
  let gaze: BodhiGaze | null = null;
  let bodhiArms: BodhiArms | null = null;
  let attacks: BodhiAttacks | null = null;
  const attackTarget = new THREE.Vector3();
  // Pawns (M6): each slam's hand raises one from the floor where it lands.
  const pawns = new PawnField(stage.scene, ROOM.floorY);
  // Bodhi's eyes as targets, once the figure is in.
  let bodhiTargets: BodhiTargets | null = null;
  // How he comes back in Endless.
  let revival: BodhiRevival | null = null;
  /** Bodhi has fallen for good (a Volley won). */
  let fallen = false;
  // Arrows strike the pawns' eyes and Bodhi's eyes: the nearest along the arrow takes the hit.
  session.setArrowTargets((from, to) => {
    const pawnHit = pawns.probeArrow(from, to);
    const bodhiHit = bodhiTargets?.probeArrow(from, to) ?? null;
    const hit =
      pawnHit && bodhiHit ? (pawnHit.t <= bodhiHit.t ? pawnHit : bodhiHit) : (pawnHit ?? bodhiHit);
    hit?.apply();
    return hit !== null;
  });
  // The reticle aims at the first pawn or Bodhi eye in its line, so arrows converge on it.
  session.setAimReach((origin, dir, max) => {
    const reach = pawns.aimReach(origin, dir, max);
    return bodhiTargets ? bodhiTargets.aimReach(origin, dir, reach) : reach;
  });
  // The game's rules (§4.3): what ends it, and the count for the summary.
  const encounter = new Encounter((outcome) => {
    if (!outcome.won) pawns.halt();
    session.finish(outcome);
  });
  // How the fight runs (§4.4): which eye opens, and what Bodhi does next.
  const armAlive = (arm: number): boolean => bodhiTargets?.armAlive(arm) ?? false;
  const director = new EyeDirector(
    Array.from({ length: ARM_COUNT }, (_, k) => k),
    armAlive,
  );
  const planner = new AttackPlanner(armAlive);
  /** Endless: each revival leaves less time (ESCALATION). */
  const setPressure = (revivals: number): void => {
    const pressure = pressureAfter(revivals);
    director.pressure = pressure;
    planner.pressure = pressure;
    if (bodhiTargets) bodhiTargets.regrowSeconds = pressure.regrowSeconds;
  };
  // While his face is protected, a hand covers it when Branch draws on it.
  const faceGuard = new FaceGuard();
  const blocks: BlockDriver[] = [];
  /** Debug: whether Bodhi attacks on his own. */
  let autoAttack = true;
  /** One step of the fight, by Bodhi's own time (none passes while he is stunned). */
  const fight = (dt: number): void => {
    if (!bodhiArms || !bodhiTargets) return;
    const arms = bodhiArms;
    if (!stun.active) director.wake();
    director.update(dt, (arm) => arms.atRest(arm));
    bodhiTargets.open = director.exposed;
    if (!autoAttack || dt <= 0) return;
    const player = session.attackTarget(attackTarget, ROOM.floorY);
    const across = player.x - BODHI.position.x;
    const move = planner.update(dt, {
      busy: bodhiArms.stage !== null,
      across,
      distance: Math.hypot(across, player.z - BODHI.position.z),
      openEye: director.open,
      guarding: bodhiArms.guarding,
      roomForPawns: pawns.activeCount < PAWN_MARCH.maxActive,
    });
    if (move) bodhiArms.play(move.arm, move.action);
  };
  /** Raises, aims and lowers the hand at Bodhi's face. `dt` is real time: it drops while stunned. */
  const guardFace = (dt: number, player: THREE.Vector3): void => {
    if (!bodhiArms || !bodhiTargets) return;
    const arms = bodhiArms;
    const targets = bodhiTargets;
    const playing = session.currentMode === 'play' && encounter.playing && !revival?.running;
    const aim = session.drawnAim;
    const near = faceGuard.arm === null ? FACE_GUARD.aimNear : FACE_GUARD.aimKeep;
    const arm = faceGuard.update(dt, {
      exposed: !playing || stun.active || targets.open.includes('face'),
      aimed: aim !== null && targets.nearFace(stage.camera.position, aim, near),
      across: player.x - BODHI.position.x,
      free: (k) =>
        blocks.some((b) => b.arm === k) &&
        armAlive(k) &&
        arms.atRest(k) &&
        clearOf(arms.stage, k) &&
        k !== director.open &&
        k !== director.waiting,
      wanted: (k) => !armAlive(k) || k === director.waiting || !clearOf(arms.stage, k),
    });
    for (const block of blocks) block.aimAt(player, dt);
    arms.guard(arm);
    targets.shield = arms.guarding;
  };
  pawns.onDestroyed(() => {
    encounter.pawnDestroyed();
    director.pawnDestroyed();
  });
  pawns.onReached(() => encounter.playerStruck('pawn'));
  session.setCrowd(() => pawns.spots);
  // A new game, or leaving one: everything goes back to how a game starts.
  session.onBegin((mode) => {
    fallen = false;
    revival?.cancel();
    pawns.clear();
    stun.clear();
    stage.trail.reset();
    bellSet?.rest();
    bodhiArms?.reset();
    attacks?.clear();
    bodhiTargets?.restore();
    setPressure(0);
    director.begin();
    planner.begin();
    faceGuard.begin();
    if (bodhiTargets) {
      bodhiTargets.revives = mode === 'endless';
      bodhiTargets.guarded = mode !== null;
      bodhiTargets.open = [];
      bodhiTargets.shield = null;
    }
    if (mode) encounter.begin(mode);
    else encounter.stop();
  });
  session.setEyeProbe((origin, dir, out) => pawns.nearestEye(origin, dir, out)); // debug shot log
  const gazeTarget = new THREE.Vector3();
  let frames = 0;
  let frameWindowStart = performance.now();
  let frameStats = 'frame: measuring';
  // Holds 30 fps by lowering the render resolution when frames run long (see DynamicResolution).
  const resolution = new DynamicResolution();
  let lastFrame = performance.now();
  // A new scale is applied at the start of the next frame: resizing clears the canvas, so doing it
  // after a frame is drawn would show that cleared (black) canvas for one frame.
  let pendingScale: number | null = null;
  // Time spent per window: in fixed updates (and how many ran) and in issuing the render.
  let updateMs = 0;
  /** When Bodhi's arms last updated (they run once per drawn frame, on real time). */
  let armsLast = performance.now();
  /** Per-system update time this window (ms), for the debug line. */
  const sys = { session: 0, arms: 0, pawns: 0, body: 0 };
  let updateSteps = 0;
  let renderMs = 0;
  let worstFrameMs = 0;
  // Started once everything has loaded (see the end of this file).
  const handlers: LoopHandlers = {
    update: (step) => {
      const updateStart = performance.now();
      let t0 = updateStart;
      // Adds the time since the last mark to one system's total, for the debug line.
      const mark = (key: keyof typeof sys): void => {
        const now = performance.now();
        sys[key] += now - t0;
        t0 = now;
      };
      session.update(step);
      mark('session');
      // Gameplay time stops while the game is paused (§4.2): the stun and the pawns hold.
      const paused = session.frozen;
      if (!paused) stun.update(step);
      // While he is being brought back there is no fight, and his wait starts over after it.
      if (session.currentMode === 'play' && encounter.playing && !revival?.running) {
        encounter.advance(step);
        fight(step * stun.pace);
      }
      const shudder = { amount: stun.tremor, seconds: stun.seconds };
      if (bodhiArms) {
        // Bodhi's arms and attacks run once per drawn frame (in render): their collision planning is
        // too costly to repeat for every fixed step.
        const target = session.attackTarget(attackTarget, ROOM.floorY);
        Object.assign(pawns.stun, shudder, { pace: stun.pace });
        if (!paused) pawns.update(step, target);
        if (!paused) bodhiTargets?.update(step);
        mark('pawns');
      }
      // The body first (its head recoils), then the gaze, which follows the head bone.
      if (bodhiBody) {
        Object.assign(bodhiBody.shudder, shudder);
        bodhiBody.update(step);
        gaze?.setHeadFrame(bodhiBody.headFrame);
      }
      gaze?.update(step * stun.pace, session.gazeTarget(gazeTarget));
      eyes?.setOpen(stun.active ? BELL_STUN.eyesOpen : 1);
      eyes?.setGuard(bodhiTargets?.openNames);
      eyes?.update(step);
      mark('body');
      const seconds = performance.now() / 1000;
      stage.groundFog.setTime(seconds);
      if (figureRoot) {
        setEyeTime(figureRoot, seconds);
        setBodyTime(figureRoot, seconds);
      }
      updateMs += performance.now() - updateStart;
      updateSteps += 1;
    },
    render: () => {
      if (pendingScale !== null) {
        stage.setResolutionScale(pendingScale);
        pendingScale = null;
      }
      // The real time since the last frame. Whole fixed steps arrive unevenly (one on some frames,
      // two on others), which made the arms and the bells judder.
      const armsStart = performance.now();
      const dt = Math.min((armsStart - armsLast) / 1000, 0.1);
      armsLast = armsStart;
      if (bodhiArms) {
        // Bodhi's arms and attacks: once per frame.
        const shudder = { amount: stun.tremor, seconds: stun.seconds };
        if (figureRoot) {
          // The whole figure shakes a little too.
          const shake = shudder.amount * BELL_STUN.bodyMetres;
          figureRoot.position.set(
            figureHome.x + tremble(shudder.seconds, 0.7) * shake,
            figureHome.y,
            figureHome.z + tremble(shudder.seconds, 3.1) * shake,
          );
          figureRoot.updateMatrixWorld(true);
        }
        Object.assign(bodhiArms.shudder, shudder);
        const target = session.attackTarget(attackTarget, ROOM.floorY);
        revival?.undo();
        if (!session.frozen) {
          guardFace(dt, target);
          // As he falls, whatever he was doing stops where it is.
          const pace = fallen || revival?.falling ? 0 : stun.pace;
          attacks?.update(dt, bodhiArms, target, pace);
          const strike = attacks?.strike;
          if (strike && bodhiTargets?.armAlive(strike.arm)) encounter.playerStruck(strike.killer);
        } else if (!bodhiArms.stage && bodhiArms.guarding === null && !stun.active) {
          // Paused: the arms idle on, but an attack (or a stun) waits where it is.
          bodhiArms.update(dt);
        }
        revival?.update(session.frozen ? 0 : dt);
        sys.arms += performance.now() - armsStart;
      }
      const renderStart = performance.now();
      // The swing is the bells' cooldown, so it holds with the rest of the game while paused.
      if (!session.frozen) bellSet?.update(dt);
      // On real time even while paused: the arms idle on then, and their paint must keep drying.
      stage.trail.advance(dt);
      stage.render();
      const now = performance.now();
      renderMs += now - renderStart;
      // The first frames are slow for reasons the resolution cannot help.
      if (stage.autoResolution && ready) {
        const next = resolution.sample(now - lastFrame);
        if (next !== null) pendingScale = next;
      }
      worstFrameMs = Math.max(worstFrameMs, now - lastFrame);
      lastFrame = now;
      frames += 1;
      if (now - frameWindowStart >= 1000) {
        const ms = (now - frameWindowStart) / frames;
        // CPU time per frame: if update + render is well under the frame time, the GPU is the limit.
        frameStats =
          `frame: ${ms.toFixed(1)} ms (${(1000 / ms).toFixed(0)} fps), scale ${Math.round(stage.renderScale * 100)}%, worst ${worstFrameMs.toFixed(0)} ms\n` +
          `cpu: update ${(updateMs / frames).toFixed(1)} ms (${(updateSteps / frames).toFixed(1)} steps), ` +
          `render ${(renderMs / frames).toFixed(1)} ms\n` +
          `per frame: session ${(sys.session / frames).toFixed(1)}, arms ${(sys.arms / frames).toFixed(1)}, ` +
          `pawns ${(sys.pawns / frames).toFixed(1)}, body ${(sys.body / frames).toFixed(1)} ms` +
          (bodhiArms
            ? `\narms per frame: rigs ${(bodhiArms.profile.rigs / frames).toFixed(1)}, plan ${(bodhiArms.profile.plan / frames).toFixed(1)}, ` +
              `follow ${(bodhiArms.profile.follow / frames).toFixed(1)}, guard ${(bodhiArms.profile.guard / frames).toFixed(1)}, ` +
              `attacks ${((attacks?.profile.attacks ?? 0) / frames).toFixed(1)} ms`
            : '');
        sys.session = sys.arms = sys.pawns = sys.body = 0;
        if (bodhiArms) {
          bodhiArms.profile.rigs = bodhiArms.profile.plan = 0;
          bodhiArms.profile.follow = bodhiArms.profile.guard = 0;
        }
        if (attacks) attacks.profile.attacks = 0;
        frames = 0;
        updateMs = 0;
        updateSteps = 0;
        renderMs = 0;
        worstFrameMs = 0;
        frameWindowStart = now;
      }
    },
  };

  const bells = loadBells(stage.scene).then((loaded) => {
    bellSet = loaded;
    loaded?.onRing(playBellRing);
    // A bell that is still swinging rings, but does not stun again until it settles.
    loaded?.onRing((ring) => {
      if (!ring.settled || revival?.running || fallen) return;
      stun.ring();
      director.stun();
    });
    session.setBells(loaded);
  });
  // Bodhi: the body and the five rigged arms load together, then the figure is placed.
  const figureLoad = loadFigure();
  const armLoads = Array.from({ length: ARM_COUNT }, (_, k) => BodhiArmRig.load(k));
  const bodhi = Promise.all([figureLoad, Promise.all(armLoads)]).then(([loaded, rigs]) => {
    const figure = loaded.figure;
    figureRoot = figure;
    bodhiBody = loaded.body;
    // Scale: the metres per unit the arm attacks were authored for (laser manifest, Blender).
    const scale = (rigs[2]?.manifest['laser'] as { game_scale?: number } | undefined)?.game_scale;
    if (!scale) throw new Error('arm 2 manifest has no laser.game_scale: cannot scale Bodhi');
    // Placement (§4.8): the body sits on the floor, centred on BODHI.position at the far end.
    const body = figure.getObjectByName('body');
    figure.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(body ?? figure);
    const centre = box.getCenter(new THREE.Vector3());
    figure.scale.setScalar(scale);
    figure.position.set(
      BODHI.position.x - centre.x * scale,
      ROOM.floorY - box.min.y * scale,
      BODHI.position.z - centre.z * scale,
    );
    stage.trail.shield(figure);
    for (const rig of rigs) {
      rig.measureFrame = figure;
      applyDissolve(rig.root);
      stage.trail.track(rig);
      figure.add(rig.root);
    }
    figureHome.copy(figure.position);
    stage.scene.add(figure);
    bodhiArms = new BodhiArms(rigs);
    // Laser and throw: registers their actions on arms 2, 1 and 3 (before the attack list).
    attacks = new BodhiAttacks(stage.scene, rigs, ROOM.floorY);
    for (const rig of rigs) {
      const block = addBlock(rig);
      if (block) blocks.push(block);
    }
    // Sludge from the throws slows Branch where he walks through it.
    const sludgeAt = attacks;
    session.setSlowField((point) => sludgeAt.slowAt(point.setY(ROOM.floorY)));
    attacks.onSlamLift((_arm, point, ceiling) => {
      const target = session.attackTarget(attackTarget, ROOM.floorY);
      // Later stages raise more at once, side by side. Refused at the cap (PAWN_MARCH.maxActive).
      const { pawnsPerSlam } = ENCOUNTER;
      const count = pawnsPerSlam[Math.min(director.stage, pawnsPerSlam.length) - 1] ?? 1;
      for (const offset of pawnOffsets(count))
        pawns.spawn({ x: point.x + offset, z: point.z }, target, 1, undefined, ceiling);
      // if (!spawned) console.info(`slam arm ${_arm}: pawn cap reached`);
    });
    // Over the whole figure, so the palm eyes take part in the eyelid, flash and gaze.
    eyes = new EyeController(figure);
    gaze = new BodhiGaze(figure);
    // The gaze places the hood void, following the rigged head (BodhiBody.headFrame).
    loaded.body.gazeDrivesHood = true;
    // Arrows at the palm eyes destroy hands; at the face eye, Bodhi (§4.4).
    const targets = new BodhiTargets(body ?? figure, rigs, (name) => eyes?.hit(name));
    bodhiTargets = targets;
    targets.onHandDestroyed(() => encounter.armDestroyed());
    revival = new BodhiRevival(
      stage,
      loaded.body.root,
      rigs,
      {
        gone: () => {
          bodhiArms?.reset();
          attacks?.drop();
        },
        seen: () => pawns.repower(),
        done: () => {
          targets.restore();
          setPressure(encounter.revivals);
          planner.begin();
          faceGuard.begin();
        },
      },
      (arm) => targets.dissolved(arm),
    );
    const back = revival;
    /** Debug: the revival is only being looked at, so it must not win a Volley. */
    let rehearsing = false;
    targets.onDefeated(() => {
      // Endless brings him back; in a Volley he is gone. Either way his pawns lose their power.
      stun.clear();
      pawns.depower();
      if (targets.revives) back.begin();
      else fallen = true;
      if (!rehearsing) encounter.bodhiFell();
    });
    targets.onLanded((eye, destroyed) => {
      director.hit(eye, destroyed);
      targets.open = director.exposed;
    });
    // Each hit hurts: the face eye snaps the head back; a palm eye shakes its arm. An arm already
    // in an action (an attack) keeps it; the eye still flashes and squints with the rest.
    const armsNow = bodhiArms;
    targets.onBlocked((arm) => armsNow.flinch(arm));
    targets.onHit((arm) => {
      if (arm === null) loaded.body.playHurt();
      else if (stun.active) stun.jolt();
      else armsNow.play(arm, 'hurt');
    });
    if (!DEBUG_PANEL) return;
    // Debug menu trimmed for assembly: render scale, texture filtering and antialiasing,
    // plus Bodhi's attacks and dissolve. The full menu (buildTuningItems) is in debug/bindings.ts.
    const kept = new Set([
      'perf.renderScale',
      'perf.anisotropy',
      'perf.msaa',
      'perf.fogResolution',
    ]);
    const items = [
      ...performanceItems(stage).filter((item) => kept.has(item.id)),
      {
        kind: 'toggle' as const,
        id: 'fight.auto',
        label: 'Bodhi attacks on his own',
        value: true,
        defaultValue: true,
        apply: (on: boolean) => {
          autoAttack = on;
        },
      },
      {
        kind: 'action' as const,
        id: 'fight.eye',
        label: 'Open the next eye',
        run: () => director.skip(),
      },
      {
        kind: 'action' as const,
        id: 'fight.revive',
        label: 'Play the revival (any mode)',
        run: () => {
          back.cancel();
          fallen = false;
          targets.restore();
          const { revives } = targets;
          targets.revives = true;
          rehearsing = true;
          targets.defeat();
          rehearsing = false;
          targets.revives = revives;
        },
      },
      {
        kind: 'action' as const,
        id: 'fight.defeat',
        label: 'Defeat Bodhi (wins a Volley)',
        run: () => targets.defeat(),
      },
      ...attackItems(bodhiArms),
      ...[0, 1].map((index) => ({
        kind: 'action' as const,
        id: `bell.${index}`,
        label: `Ring bell ${index}`,
        run: () => bellSet?.strike(index),
      })),
      {
        kind: 'action' as const,
        id: 'bodhi.restore',
        label: 'Restore Bodhi',
        run: () => {
          back.cancel();
          fallen = false;
          pawns.repower();
          targets.restore();
        },
      },
      ...dissolveItems([
        ...(body ? [{ name: 'body', root: body }] : []),
        ...rigs.map((rig) => ({ name: rig.root.name, root: rig.root })),
      ]),
    ];
    mountDebugPanel(new TuningMenu(items, { onReset: () => undefined }), () => frameStats);
    // console.info(
    //   `${describeBuild()}: figure loaded (${profile.tier}), ${scale.toFixed(3)} m/unit`,
    // );
  });

  // Behind the loading screen: load everything, and draw it all once.
  const assets = [
    stage.roomReady,
    loadEntrance(stage.scene),
    loadBackdrop(stage.scene),
    bells,
    figureLoad,
    ...armLoads,
    bodhi,
    pawns.preload(),
    session.preload(),
  ];
  const prepare = async (): Promise<void> => {
    startLoop(handlers);
    await nextFrames(2);
    session.prepare();
    revival?.warm(true);
    await nextFrames(6);
    revival?.warm(false);
  };
  runLoad(assets, prepare, (share) => loading.setProgress(share))
    .then(() => {
      ready = true;
      loading.finish();
    })
    .catch((error: unknown) => {
      console.error('the game failed to load', error);
      loading.fail();
    });
}
