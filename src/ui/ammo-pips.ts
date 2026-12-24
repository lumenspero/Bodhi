import { AMMO } from '../game/ammo';

/** Pip ring radius around the reticle, and its arc from top to bottom on the right, in degrees. */
const RADIUS_PX = 30;
const ARC_DEG = 144;

const STYLE = `
.ammo-pips { position: fixed; left: 50%; top: 50%; width: 0; height: 0; display: none;
  pointer-events: none; z-index: 8; }
.ammo-pips.on { display: block; }
.ammo-pip { position: absolute; width: 7px; height: 7px; margin: -3.5px 0 0 -3.5px; border-radius: 50%;
  background: rgba(125, 255, 176, 0.85); box-shadow: 0 0 4px rgba(61, 255, 136, 0.55);
  transition: opacity 0.12s ease-out, transform 0.12s ease-out; }
.ammo-pip.spent { opacity: 0; transform: scale(0.4); }
.ammo-pip.respawn { animation: ammo-pip-respawn 0.45s ease-out; }
@keyframes ammo-pip-respawn {
  0% { opacity: 0; transform: scale(0.2); box-shadow: 0 0 0 rgba(61, 255, 136, 0); }
  55% { opacity: 1; transform: scale(1.7); box-shadow: 0 0 12px rgba(61, 255, 136, 0.95); }
  100% { opacity: 1; transform: scale(1); box-shadow: 0 0 4px rgba(61, 255, 136, 0.55); }
}`;

/**
 * Arrow pips for the aim camera: one round pip per arrow Branch has, on a half circle to the
 * right of the reticle, centred on it. Pips go out one at a time as arrows are spent, from the
 * bottom up, and pop back in with a glow as they respawn.
 */
export class AmmoPips {
  private readonly root: HTMLDivElement;
  private readonly pips: HTMLDivElement[];

  constructor(parent: HTMLElement = document.body, capacity: number = AMMO.capacity) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    document.head.append(style);
    this.root = document.createElement('div');
    this.root.className = 'ammo-pips';
    this.pips = Array.from({ length: capacity }, (_, i) => {
      const pip = document.createElement('div');
      pip.className = 'ammo-pip';
      // Top to bottom down the right half: -ARC/2 (up) to +ARC/2 (down), from straight right.
      const t = capacity > 1 ? i / (capacity - 1) : 0.5;
      const angle = ((t - 0.5) * ARC_DEG * Math.PI) / 180;
      pip.style.left = `${(Math.cos(angle) * RADIUS_PX).toFixed(1)}px`;
      pip.style.top = `${(Math.sin(angle) * RADIUS_PX).toFixed(1)}px`;
      pip.addEventListener('animationend', () => pip.classList.remove('respawn'));
      this.root.append(pip);
      return pip;
    });
    parent.append(this.root);
  }

  /** Shows the pips (aim camera only) with `count` lit. */
  set(count: number, visible: boolean): void {
    this.root.classList.toggle('on', visible);
    this.pips.forEach((pip, i) => pip.classList.toggle('spent', i >= count));
  }

  /** Plays the respawn pop on these slots. */
  respawn(slots: readonly number[]): void {
    for (const slot of slots) {
      const pip = this.pips[slot];
      if (!pip) continue;
      pip.classList.remove('respawn');
      void pip.offsetWidth; // restart the animation if it is already running
      pip.classList.add('respawn');
    }
  }
}
