import { describe, expect, it } from 'vitest';
import { likeEscape } from './explore.controller.js';

describe('likeEscape', () => {
  it('neutralise les caractères spéciaux du filtre', () => {
    expect(likeEscape('50%_off')).toBe('50 off');
    expect(likeEscape('a,b(c)*')).toBe('a b c');
    expect(likeEscape('  Real   Madrid ')).toBe('Real Madrid');
  });
  it('ne laisse pas passer une injection de filtre', () => {
    expect(likeEscape("x%,name.ilike.%")).not.toMatch(/[%,]/);
  });
});
