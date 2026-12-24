/** The two games in the main menu (§4.3). */
export type GameMode = 'volley' | 'endless';

/** What can kill Branch, in one hit. Sludge only slows him. */
export type Killer = 'pawn' | 'laser' | 'slam' | 'swipe';

/** What the player did, for the summary. */
export interface Tally {
  /** Destroyed. */
  pawns: number;
  arms: number;
  /** Endless: how often Bodhi had to be brought back. */
  revivals: number;
  /** Seconds of fighting (see `advance`). */
  seconds: number;
}

const newTally = (): Tally => ({ pawns: 0, arms: 0, revivals: 0, seconds: 0 });

export interface Outcome {
  mode: GameMode;
  won: boolean;
  /** What killed Branch, or null on a win. */
  killer: Killer | null;
  tally: Tally;
}

/**
 * One game from start to end: what was destroyed, and how it ended. A Volley is won when Bodhi
 * falls; in Endless he revives, so it only ends when Branch is hit. Events outside a game (from the
 * menu, or after the end) do not count. Pure logic.
 */
export class Encounter {
  private mode: GameMode | null = null;
  private tally = newTally();

  constructor(private readonly onEnd: (outcome: Outcome) => void) {}

  get playing(): boolean {
    return this.mode !== null;
  }

  /** Endless: how often Bodhi has been brought back in this game. */
  get revivals(): number {
    return this.tally.revivals;
  }

  begin(mode: GameMode): void {
    this.mode = mode;
    this.tally = newTally();
  }

  /** Leaves the game without an ending (quit to the menu). */
  stop(): void {
    this.mode = null;
  }

  /** Lets fighting time pass: not while paused, nor while Bodhi is being brought back. */
  advance(dt: number): void {
    if (this.playing) this.tally.seconds += dt;
  }

  pawnDestroyed(): void {
    if (this.playing) this.tally.pawns += 1;
  }

  armDestroyed(): void {
    if (this.playing) this.tally.arms += 1;
  }

  /** Bodhi's last face hit. Ends a Volley; in Endless he comes back, and it counts. */
  bodhiFell(): void {
    if (this.mode === 'volley') this.end(true, null);
    else if (this.mode === 'endless') this.tally.revivals += 1;
  }

  playerStruck(killer: Killer): void {
    this.end(false, killer);
  }

  private end(won: boolean, killer: Killer | null): void {
    const { mode } = this;
    if (mode === null) return;
    this.mode = null;
    this.onEnd({ mode, won, killer, tally: { ...this.tally } });
  }
}
