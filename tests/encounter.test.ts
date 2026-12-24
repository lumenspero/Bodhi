import { describe, expect, it } from 'vitest';
import { Ammo } from '../src/game/ammo';
import { Encounter, type Outcome } from '../src/game/encounter';
import { clockTime } from '../src/ui/end-screen';
import { LOST_OPTIONS, PAUSE_OPTIONS, WON_OPTIONS } from '../src/ui/menu-model';

const game = (): { encounter: Encounter; ends: Outcome[] } => {
  const ends: Outcome[] = [];
  return { encounter: new Encounter((outcome) => ends.push(outcome)), ends };
};

describe('encounter', () => {
  it('wins a Volley when Bodhi falls, with the count', () => {
    const { encounter, ends } = game();
    encounter.begin('volley');
    for (let i = 0; i < 3; i++) encounter.pawnDestroyed();
    encounter.armDestroyed();
    encounter.bodhiFell();
    expect(ends).toEqual([
      {
        mode: 'volley',
        won: true,
        killer: null,
        tally: { pawns: 3, arms: 1, revivals: 0, seconds: 0 },
      },
    ]);
    expect(encounter.playing).toBe(false);
  });

  it('never wins Endless, and still ends it on a hit', () => {
    const { encounter, ends } = game();
    encounter.begin('endless');
    encounter.bodhiFell();
    expect(encounter.playing).toBe(true);
    encounter.playerStruck('laser');
    expect(ends.map((e) => [e.won, e.killer])).toEqual([[false, 'laser']]);
  });

  it('counts the revivals and the time fought in Endless', () => {
    const { encounter, ends } = game();
    encounter.advance(5); // still in the menu
    encounter.begin('endless');
    encounter.advance(60);
    encounter.bodhiFell();
    encounter.advance(23.9);
    encounter.bodhiFell();
    encounter.playerStruck('pawn');
    encounter.advance(10);
    expect(ends[0]?.tally).toMatchObject({ revivals: 2, seconds: 83.9 });
    expect([0, 9.9, 83.9, 3600].map(clockTime)).toEqual(['0:00', '0:09', '1:23', '60:00']);
  });

  it('ends once: whatever comes after does not count', () => {
    const { encounter, ends } = game();
    encounter.begin('volley');
    encounter.playerStruck('slam');
    encounter.playerStruck('pawn');
    encounter.bodhiFell();
    encounter.pawnDestroyed();
    expect(ends).toHaveLength(1);
    expect(ends[0]?.tally).toEqual({ pawns: 0, arms: 0, revivals: 0, seconds: 0 });
  });

  it('counts nothing from the menu, and starts each game from zero', () => {
    const { encounter, ends } = game();
    encounter.pawnDestroyed();
    encounter.playerStruck('swipe');
    expect(ends).toHaveLength(0);
    encounter.begin('volley');
    encounter.pawnDestroyed();
    encounter.stop();
    encounter.begin('volley');
    encounter.playerStruck('pawn');
    expect(ends[0]?.tally.pawns).toBe(0);
  });
});

describe('a new game', () => {
  it('fills the quiver, even from empty', () => {
    const ammo = new Ammo();
    while (ammo.spend());
    ammo.reset();
    expect(ammo.count).toBe(ammo.capacity);
    expect(ammo.update(100)).toEqual([]);
  });

  it('puts another try first, and always offers the way back to the menu', () => {
    expect(LOST_OPTIONS[0]).toBe('retry');
    expect(WON_OPTIONS[0]).toBe('again');
    for (const options of [LOST_OPTIONS, WON_OPTIONS]) {
      expect(options).toContain('camera');
      expect(options.at(-1)).toBe('home');
    }
    expect(PAUSE_OPTIONS.at(-1)).toBe('quit');
  });
});
