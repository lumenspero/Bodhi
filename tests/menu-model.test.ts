import { describe, expect, it } from 'vitest';
import { MENU_OPTIONS, MenuModel } from '../src/ui/menu-model';

describe('MenuModel', () => {
  it('starts on the first option, volley', () => {
    expect(new MenuModel().selected).toBe('volley');
  });

  it('moves down and up through the options', () => {
    const menu = new MenuModel();
    menu.move(1);
    expect(menu.selected).toBe('endless');
    menu.move(-1);
    expect(menu.selected).toBe('volley');
  });

  it('wraps at both ends', () => {
    const menu = new MenuModel();
    menu.move(-1);
    expect(menu.selected).toBe(MENU_OPTIONS[MENU_OPTIONS.length - 1]);
    menu.move(1);
    expect(menu.selected).toBe('volley');
  });

  it('highlights the hovered row and ignores rows that do not exist', () => {
    const menu = new MenuModel();
    menu.hover(2);
    expect(menu.selected).toBe('camera');
    menu.hover(9);
    menu.hover(-1);
    menu.hover(1.5);
    expect(menu.selected).toBe('camera');
  });

  it('confirm returns the highlighted option', () => {
    const menu = new MenuModel();
    menu.hover(3);
    expect(menu.confirm()).toBe('credits');
  });

  it('refuses an empty option list', () => {
    expect(() => new MenuModel([])).toThrow(RangeError);
  });
});
