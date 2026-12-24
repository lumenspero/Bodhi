import { describe, expect, it } from 'vitest';
import { APP_NAME, describeBuild } from '../src/core/app';

describe('app', () => {
  it('names the game', () => {
    expect(APP_NAME).toBe('Bodhi');
  });

  it('describes the build with its version', () => {
    expect(describeBuild()).toBe('Bodhi 0.1.0');
  });
});
