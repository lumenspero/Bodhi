import { MENU_OPTIONS, MenuModel, type MenuOption } from './menu-model';

const LABELS: Record<MenuOption, string> = {
  volley: 'Volley',
  endless: 'Endless',
  resume: 'Resume',
  camera: 'Camera',
  credits: 'Credits',
  quit: 'Quit to menu',
  retry: 'Retry',
  again: 'Play again',
  home: 'Return to menu',
};

const STYLE = `
/* A 4:3 frame centred in the viewport, as large as fits, so its corner sits inside a 16:9 screen. */
.menu-frame {
  position: fixed;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: min(100vw, calc(100vh * 4 / 3));
  aspect-ratio: 4 / 3;
  pointer-events: none;
  z-index: 10;
}
.menu-box {
  position: absolute;
  right: 4%;
  bottom: 6%;
  pointer-events: auto;
  min-width: 150px;
  padding: 10px 0;
  border: 1px solid rgba(61, 255, 136, 0.55);
  background: rgba(4, 10, 6, 0.55);
  font: 500 15px system-ui, sans-serif;
  letter-spacing: 0.04em;
  user-select: none;
}
.menu-box[hidden] { display: none; }
.menu-paused {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  /* Letter spacing trails the last letter; pad the front by the same so the word is centred. */
  padding-left: 0.3em;
  white-space: nowrap;
  font: 300 clamp(40px, 7vw, 110px) system-ui, sans-serif;
  letter-spacing: 0.3em;
  color: rgba(125, 255, 176, 0.32);
  text-shadow: 0 0 28px rgba(61, 255, 136, 0.25);
  pointer-events: none;
  display: none;
}
.menu-frame.paused .menu-paused { display: block; }
.menu-row {
  position: relative;
  padding: 6px 18px 6px 34px;
  color: rgba(190, 230, 205, 0.7);
  cursor: pointer;
}
.menu-row.lit {
  color: #7dffb0;
  text-shadow: 0 0 6px rgba(61, 255, 136, 0.35);
}
.menu-row::before {
  content: '';
  position: absolute;
  left: 14px;
  top: 50%;
  width: 0;
  height: 0;
  border-top: 5px solid transparent;
  border-bottom: 5px solid transparent;
  border-left: 7px solid #7dffb0;
  transform: translateY(-50%);
  opacity: 0;
}
.menu-row.lit::before { opacity: 1; }
`;

/**
 * The floating menu (§4.2), drawn as a small outlined box in the bottom-right corner. Each row
 * has a triangle cursor on its left, the highlighted row glows softly, and the options are
 * Volley, Endless, Camera and Credits; the pause and end menus have their own (menu-model). Hover,
 * click, Enter and the arrow keys all work.
 */
export class FloatingMenu {
  private model = new MenuModel();
  private options: readonly MenuOption[] = MENU_OPTIONS;
  private readonly frame: HTMLDivElement;
  private readonly box: HTMLDivElement;
  private rows: HTMLDivElement[] = [];
  private readonly paused: HTMLDivElement;
  private onPick: ((option: MenuOption) => void) | null = null;

  constructor(parent: HTMLElement = document.body) {
    const style = document.createElement('style');
    style.textContent = STYLE;
    parent.append(style);

    this.frame = document.createElement('div');
    this.frame.className = 'menu-frame';
    this.box = document.createElement('div');
    this.box.className = 'menu-box';
    this.box.setAttribute('role', 'menu');
    this.buildRows();
    this.frame.append(this.box);
    this.paused = document.createElement('div');
    this.paused.className = 'menu-paused';
    this.paused.textContent = 'PAUSED';
    this.frame.append(this.paused);
    parent.append(this.frame);
    window.addEventListener('keydown', (event) => {
      if (this.box.hidden) return;
      if (event.key === 'ArrowUp' || event.key === 'w' || event.key === 'W') this.move(-1);
      else if (event.key === 'ArrowDown' || event.key === 's' || event.key === 'S') this.move(1);
      else if (event.key === 'Enter' || event.key === ' ') {
        // A key still held from play (Space fires) does not pick an option.
        if (!event.repeat) this.confirm();
      } else return;
      event.preventDefault();
    });
    this.redraw();
  }

  /** Swaps the rows (the main menu, or Resume while paused) and highlights the first. */
  setOptions(options: readonly MenuOption[]): void {
    if (options.length === this.options.length && options.every((o, i) => o === this.options[i]))
      return;
    this.options = options;
    this.model = new MenuModel(options);
    this.buildRows();
    this.redraw();
  }

  private buildRows(): void {
    for (const row of this.rows) row.remove();
    this.rows = this.options.map((option, i) => {
      const row = document.createElement('div');
      row.className = 'menu-row';
      row.setAttribute('role', 'menuitem');
      row.textContent = LABELS[option];
      row.addEventListener('pointerenter', () => {
        this.model.hover(i);
        this.redraw();
      });
      row.addEventListener('click', () => this.confirm());
      this.box.append(row);
      return row;
    });
  }

  /** Called with the option when the player clicks it or presses Enter. */
  onSelect(handler: (option: MenuOption) => void): void {
    this.onPick = handler;
  }

  show(visible: boolean): void {
    this.box.hidden = !visible;
  }

  /** Shows the PAUSED banner at the screen centre. It stays up in the paused free cam. */
  setPaused(paused: boolean): void {
    this.frame.classList.toggle('paused', paused);
  }

  dispose(): void {
    this.frame.remove();
  }

  private move(delta: number): void {
    this.model.move(delta);
    this.redraw();
  }

  private confirm(): void {
    this.onPick?.(this.model.confirm());
  }

  private redraw(): void {
    this.rows.forEach((row, i) => row.classList.toggle('lit', i === this.model.selectedIndex));
  }
}
