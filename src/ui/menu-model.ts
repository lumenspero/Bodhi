/** The floating menu's options (§4.2). Order is the order on screen, top to bottom. */
export const MENU_OPTIONS = ['volley', 'endless', 'camera', 'credits'] as const;
/** While paused, Resume takes the place of the two game modes. */
export const PAUSE_OPTIONS = ['resume', 'camera', 'credits', 'quit'] as const;
/** After a game: try again first, so another attempt is one key press. */
export const LOST_OPTIONS = ['retry', 'camera', 'home'] as const;
export const WON_OPTIONS = ['again', 'camera', 'home'] as const;
export type MenuOption =
  | (typeof MENU_OPTIONS)[number]
  | (typeof PAUSE_OPTIONS)[number]
  | (typeof LOST_OPTIONS)[number]
  | (typeof WON_OPTIONS)[number];

/**
 * Selection state for the floating menu, with no three.js in it so it can be tested. Keyboard
 * moves wrap around. A hover sets the highlight, and a click or Enter returns the option.
 */
export class MenuModel {
  private index = 0;

  constructor(private readonly options: readonly MenuOption[] = MENU_OPTIONS) {
    if (options.length === 0) throw new RangeError('MenuModel needs at least one option');
  }

  get selected(): MenuOption {
    return this.options[this.index] ?? this.options[0] ?? 'camera';
  }

  get selectedIndex(): number {
    return this.index;
  }

  /** Moves the highlight by `delta` rows, wrapping at both ends. */
  move(delta: number): void {
    const count = this.options.length;
    this.index = (((this.index + delta) % count) + count) % count;
  }

  /** Highlights the row under the pointer. Out-of-range rows are ignored. */
  hover(row: number): void {
    if (Number.isInteger(row) && row >= 0 && row < this.options.length) this.index = row;
  }

  /** Returns the highlighted option, the way a click or Enter does. */
  confirm(): MenuOption {
    return this.selected;
  }
}
