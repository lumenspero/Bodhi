import { describe, expect, it, vi } from 'vitest';
import { TuningMenu, roundToStep, type TuningItem } from '../src/debug/tuning';

function makeItems() {
  const apply = vi.fn();
  const toggleApply = vi.fn();
  const choiceApply = vi.fn();
  const run = vi.fn();
  const items: TuningItem[] = [
    {
      kind: 'number',
      id: 'n',
      label: 'Number',
      value: 0.5,
      defaultValue: 0.5,
      min: 0,
      max: 1,
      step: 0.1,
      apply,
    },
    {
      kind: 'toggle',
      id: 't',
      label: 'Toggle',
      value: true,
      defaultValue: true,
      apply: toggleApply,
    },
    {
      kind: 'choice',
      id: 'c',
      label: 'Choice',
      options: ['a', 'b', 'c'],
      index: 0,
      defaultIndex: 0,
      apply: choiceApply,
    },
    { kind: 'action', id: 'x', label: 'Run', run },
  ];
  return { items, apply, toggleApply, choiceApply, run };
}

describe('TuningMenu', () => {
  it('starts hidden and toggles visibility with toggleVisible', () => {
    const menu = new TuningMenu([]);
    expect(menu.visible).toBe(false);
    expect(menu.toggleVisible()).toBe(true);
    expect(menu.visible).toBe(true);
  });

  it('wraps the selection at both ends', () => {
    const { items } = makeItems();
    const menu = new TuningMenu(items);
    menu.move(-1);
    expect(menu.selected).toBe(3);
    menu.move(1);
    expect(menu.selected).toBe(0);
  });

  it('steps numbers by their step, rounds cleanly and clamps', () => {
    const { items, apply } = makeItems();
    const menu = new TuningMenu(items);
    menu.adjust(1);
    expect(apply).toHaveBeenLastCalledWith(0.6);
    for (let i = 0; i < 20; i += 1) menu.adjust(1);
    expect(apply).toHaveBeenLastCalledWith(1);
    for (let i = 0; i < 20; i += 1) menu.adjust(-1);
    expect(apply).toHaveBeenLastCalledWith(0);
  });

  it('flips toggles on adjust and on activate', () => {
    const { items, toggleApply } = makeItems();
    const menu = new TuningMenu(items);
    menu.move(1);
    menu.adjust(1);
    expect(toggleApply).toHaveBeenLastCalledWith(false);
    menu.activate();
    expect(toggleApply).toHaveBeenLastCalledWith(true);
  });

  it('cycles choices in both directions with wrap', () => {
    const { items, choiceApply } = makeItems();
    const menu = new TuningMenu(items);
    menu.move(1);
    menu.move(1);
    menu.adjust(-1);
    expect(choiceApply).toHaveBeenLastCalledWith(2);
    menu.adjust(1);
    expect(choiceApply).toHaveBeenLastCalledWith(0);
  });

  it('runs actions on activate and ignores them on adjust', () => {
    const { items, run } = makeItems();
    const menu = new TuningMenu(items);
    menu.move(-1);
    menu.adjust(1);
    expect(run).not.toHaveBeenCalled();
    menu.activate();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('resets every value to its default and runs the reset hook', () => {
    const { items, apply, toggleApply, choiceApply } = makeItems();
    const onReset = vi.fn();
    const menu = new TuningMenu(items, { onReset });
    menu.adjust(1);
    menu.move(1);
    menu.adjust(1);
    menu.move(1);
    menu.move(1);
    menu.adjust(1);
    apply.mockClear();
    toggleApply.mockClear();
    choiceApply.mockClear();

    menu.reset();
    expect(apply).toHaveBeenLastCalledWith(0.5);
    expect(toggleApply).toHaveBeenLastCalledWith(true);
    expect(choiceApply).toHaveBeenLastCalledWith(0);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it('lists the rows with the selected one marked', () => {
    const { items } = makeItems();
    const menu = new TuningMenu(items);
    menu.move(1);
    menu.adjust(1);
    const rows = menu.rows();
    expect(rows.map((row) => row.label)).toEqual(['Number', 'Toggle', 'Choice', 'Run']);
    expect(rows[1]).toEqual({ label: 'Toggle', value: 'off', selected: true });
    expect(rows[0]?.value).toBe('0.5');
    expect(rows[2]?.value).toBe('a');
    expect(rows[3]?.value).toBe('run');
  });
});

describe('roundToStep', () => {
  it('drops float noise', () => {
    expect(roundToStep(0.30000000000000004, 0.05)).toBe(0.3);
    expect(roundToStep(0.012, 0.002)).toBe(0.012);
  });
});
