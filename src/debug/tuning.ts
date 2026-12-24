/**
 * Debug tuning menu (M2.5). Pure logic: a list of values the keyboard can step, toggle or run.
 * The panel in panel.ts draws it; bindings.ts connects each item to the scene.
 */

export interface NumberItem {
  kind: 'number';
  id: string;
  label: string;
  value: number;
  defaultValue: number;
  min: number;
  max: number;
  step: number;
  apply: (value: number) => void;
}

export interface ToggleItem {
  kind: 'toggle';
  id: string;
  label: string;
  value: boolean;
  defaultValue: boolean;
  apply: (value: boolean) => void;
}

export interface ChoiceItem {
  kind: 'choice';
  id: string;
  label: string;
  options: readonly string[];
  index: number;
  defaultIndex: number;
  apply: (index: number) => void;
}

export interface ActionItem {
  kind: 'action';
  id: string;
  label: string;
  run: () => void;
}

export type TuningItem = NumberItem | ToggleItem | ChoiceItem | ActionItem;

export interface TuningRow {
  label: string;
  value: string;
  selected: boolean;
}

export interface TuningMenuOptions {
  /** Called after every item is back at its default, for state the items do not own. */
  onReset?: () => void;
}

/** Rounds to the nearest multiple of `step`, dropping float noise such as 0.30000000000000004. */
export function roundToStep(value: number, step: number): number {
  const decimals = Math.max(0, Math.ceil(-Math.log10(step)));
  return Number((Math.round(value / step) * step).toFixed(decimals));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export class TuningMenu {
  readonly items: readonly TuningItem[];
  private readonly onReset: (() => void) | undefined;
  private selectedIndex = 0;
  private shown = false;

  constructor(items: readonly TuningItem[], options: TuningMenuOptions = {}) {
    this.items = items;
    this.onReset = options.onReset;
  }

  get visible(): boolean {
    return this.shown;
  }

  get selected(): number {
    return this.selectedIndex;
  }

  /** Shows or hides the menu. Returns the new visibility. */
  toggleVisible(): boolean {
    this.shown = !this.shown;
    return this.shown;
  }

  /** Moves the selection by one row, wrapping at both ends. */
  move(delta: 1 | -1): void {
    const count = this.items.length;
    if (count === 0) return;
    this.selectedIndex = (this.selectedIndex + delta + count) % count;
  }

  /** Steps the selected value: numbers by one step, toggles flip, choices cycle. */
  adjust(direction: 1 | -1): void {
    const item = this.items[this.selectedIndex];
    if (item === undefined) return;
    switch (item.kind) {
      case 'number': {
        const value = clamp(
          roundToStep(item.value + direction * item.step, item.step),
          item.min,
          item.max,
        );
        item.value = value;
        item.apply(value);
        return;
      }
      case 'toggle':
        item.value = !item.value;
        item.apply(item.value);
        return;
      case 'choice': {
        const count = item.options.length;
        item.index = (item.index + direction + count) % count;
        item.apply(item.index);
        return;
      }
      case 'action':
        return;
    }
  }

  /** Enter or Space: flips a toggle, cycles a choice forward, runs an action. Numbers ignore it. */
  activate(): void {
    const item = this.items[this.selectedIndex];
    if (item === undefined) return;
    if (item.kind === 'action') item.run();
    else if (item.kind === 'toggle' || item.kind === 'choice') this.adjust(1);
  }

  /** Puts every value back to its default and applies it, then runs the reset hook. */
  reset(): void {
    for (const item of this.items) {
      switch (item.kind) {
        case 'number':
          item.value = item.defaultValue;
          item.apply(item.value);
          break;
        case 'toggle':
          item.value = item.defaultValue;
          item.apply(item.value);
          break;
        case 'choice':
          item.index = item.defaultIndex;
          item.apply(item.index);
          break;
        case 'action':
          break;
      }
    }
    this.onReset?.();
  }

  rows(): TuningRow[] {
    return this.items.map((item, index) => ({
      label: item.label,
      value: valueText(item),
      selected: index === this.selectedIndex,
    }));
  }
}

function valueText(item: TuningItem): string {
  switch (item.kind) {
    case 'number':
      return String(roundToStep(item.value, item.step));
    case 'toggle':
      return item.value ? 'on' : 'off';
    case 'choice':
      return item.options[item.index] ?? '';
    case 'action':
      return 'run';
  }
}
