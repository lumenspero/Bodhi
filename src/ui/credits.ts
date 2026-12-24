/** One part of the credits: a small heading, and the lines under it. */
export interface CreditsSection {
  readonly heading: string;
  readonly lines: readonly string[];
}

/** The credits, in order. The roll sets its own length, so add as many as you like. */
export const CREDITS: readonly CreditsSection[] = [
  { heading: 'Created by', lines: ['Brett Magni'] },
  { heading: 'Models', lines: ['Meshy.ai (CC BY 4.0)'] },
  { heading: 'Animation', lines: ['Blender', 'Mixamo'] },
  { heading: 'Textures', lines: ['Quixel Megascans', 'Marble Rock 02 by Poly Haven'] },
  { heading: 'Built with', lines: ['Three.js', 'postprocessing by Raoul van Rüschen', 'Vite'] },
  { heading: 'Thank you for playing', lines: [] },
];

/** How fast the roll climbs, in screen heights a second. */
const ROLL_SPEED = 0.075;

/** Seconds for a roll `height` tall to climb from below a `screen` tall window to above it. */
export function rollSeconds(height: number, screen: number): number {
  return (height / Math.max(1, screen) + 1) / ROLL_SPEED;
}

const STYLE = `
.credits { position: fixed; inset: 0; display: none; overflow: hidden; z-index: 9; cursor: default; }
.credits.on { display: block; }
.credits-roll {
  position: absolute; left: 0; right: 0; top: 100%; padding: 0 24px; text-align: center;
  font: 300 clamp(19px, 2.8vw, 38px) system-ui, sans-serif; letter-spacing: 0.12em;
  color: rgba(165, 255, 200, 0.85); text-shadow: 0 0 22px rgba(61, 255, 136, 0.3);
  animation: credits-roll 60s linear infinite;
}
.credits-title { font-size: 2.2em; letter-spacing: 0.3em; padding-left: 0.3em; margin: 0 0 1.6em; }
.credits-roll section { margin: 0 0 3.2em; }
.credits-roll h2 {
  margin: 0 0 0.9em; font-weight: 400; font-size: 0.55em; letter-spacing: 0.25em;
  text-transform: uppercase; color: rgba(125, 255, 176, 0.55);
}
.credits-roll p { margin: 0 0 0.5em; }
.credits-back {
  position: absolute; right: 24px; bottom: 20px; font: 400 14px system-ui, sans-serif;
  letter-spacing: 0.04em; color: rgba(190, 230, 205, 0.6);
}
@keyframes credits-roll {
  from { transform: translateY(0); }
  to { transform: translateY(calc(-100% - 100vh)); }
}`;

/** The credits, rolling up over the scene. Esc, a click or a tap goes back. */
export class CreditsScreen {
  private readonly root = document.createElement('div');
  private readonly roll = document.createElement('div');

  constructor(onBack: () => void, parent: HTMLElement = document.body) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    this.root.className = 'credits';
    this.roll.className = 'credits-roll';
    const add = (tag: string, text: string, to: HTMLElement, name = ''): void => {
      const element = document.createElement(tag);
      element.textContent = text;
      if (name) element.className = name;
      to.append(element);
    };
    add('p', 'Bodhi', this.roll, 'credits-title');
    for (const { heading, lines } of CREDITS) {
      const section = document.createElement('section');
      if (lines.length > 0) add('h2', heading, section);
      for (const line of lines.length > 0 ? lines : [heading]) add('p', line, section);
      this.roll.append(section);
    }
    this.root.append(this.roll);
    add('div', 'Esc or tap to go back', this.root, 'credits-back');
    this.root.addEventListener('click', onBack);
    parent.append(this.root);
  }

  /** Shows them from the start, or hides them. */
  show(on: boolean): void {
    if (on === this.root.classList.contains('on')) return;
    this.root.classList.toggle('on', on);
    if (!on) return;
    const seconds = rollSeconds(this.roll.offsetHeight, window.innerHeight);
    this.roll.style.animationDuration = `${seconds.toFixed(1)}s`;
  }
}
