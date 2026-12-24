import type { Killer, Outcome } from '../game/encounter';

const CAUSE: Record<Killer, string> = {
  pawn: 'A pawn reached you',
  laser: 'Struck by the laser',
  slam: 'Crushed by a slam',
  swipe: 'Caught by a swipe',
};

const STYLE = `
.end-screen {
  position: fixed; inset: 0; z-index: 9; pointer-events: none; opacity: 0; visibility: hidden;
  display: flex; flex-direction: column; align-items: center; padding-top: 16vh;
  font: 400 clamp(15px, 1.6vw, 20px) system-ui, sans-serif; letter-spacing: 0.04em;
  color: rgba(240, 214, 210, 0.85);
  background: radial-gradient(ellipse at center, rgba(60, 4, 6, 0.15), rgba(40, 2, 4, 0.55));
  transition: opacity 0.8s ease;
}
.end-screen.on { opacity: 1; visibility: visible; }
.end-screen.won {
  color: rgba(200, 240, 215, 0.9);
  background: radial-gradient(ellipse at center, rgba(16, 90, 52, 0.18), rgba(2, 34, 20, 0.5));
}
.end-title {
  /* Letter spacing trails the last letter; pad the front by the same so the word is centred. */
  padding-left: 0.3em; letter-spacing: 0.3em; white-space: nowrap;
  font: 300 clamp(36px, 6.5vw, 100px) system-ui, sans-serif;
  color: rgba(255, 120, 104, 0.85); text-shadow: 0 0 28px rgba(255, 60, 40, 0.35);
}
.end-screen.won .end-title {
  color: rgba(125, 255, 176, 0.9); text-shadow: 0 0 28px rgba(61, 255, 136, 0.4);
}
.end-cause { min-height: 1.4em; margin: 10px 0 26px; }
.end-tally { display: grid; grid-template-columns: auto auto; gap: 6px 28px; margin: 0; }
.end-tally dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }`;

/** Seconds as minutes and seconds: 83 is "1:23". */
export function clockTime(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * The message at the end of a game, with what was destroyed: red for Game Over, green for Victory.
 * The menu's options stay in their own box (FloatingMenu).
 */
export class EndScreen {
  private readonly root = document.createElement('div');
  private readonly title = document.createElement('div');
  private readonly cause = document.createElement('div');
  private readonly pawns = document.createElement('dd');
  private readonly arms = document.createElement('dd');
  private readonly revivals = document.createElement('dd');
  private readonly time = document.createElement('dd');
  /** Names and numbers that only an Endless game has. */
  private readonly endlessOnly: HTMLElement[] = [];

  constructor(parent: HTMLElement = document.body) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    this.root.className = 'end-screen';
    this.root.setAttribute('role', 'status');
    this.title.className = 'end-title';
    this.cause.className = 'end-cause';
    const tally = document.createElement('dl');
    tally.className = 'end-tally';
    const row = (label: string, value: HTMLElement, endless = false): void => {
      const name = document.createElement('dt');
      name.textContent = label;
      tally.append(name, value);
      if (endless) this.endlessOnly.push(name, value);
    };
    row('Time survived', this.time);
    row('Revivals', this.revivals, true);
    row('Pawns destroyed', this.pawns);
    row('Arms destroyed', this.arms);
    this.root.append(this.title, this.cause, tally);
    parent.append(this.root);
  }

  set(outcome: Outcome): void {
    this.root.classList.toggle('won', outcome.won);
    this.title.textContent = outcome.won ? 'VICTORY' : 'GAME OVER';
    this.cause.textContent = outcome.killer ? CAUSE[outcome.killer] : '';
    this.pawns.textContent = String(outcome.tally.pawns);
    this.arms.textContent = String(outcome.tally.arms);
    this.revivals.textContent = String(outcome.tally.revivals);
    this.time.textContent = clockTime(outcome.tally.seconds);
    for (const el of this.endlessOnly) el.hidden = outcome.mode !== 'endless';
  }

  show(visible: boolean): void {
    this.root.classList.toggle('on', visible);
  }
}
