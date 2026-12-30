import { afterEach, describe, expect, it } from 'vitest';
import { balls, DEFAULT_LANG, glue, lang, points, read, say, setLang } from '../src/core/i18n';
import { DEFAULT_SETTINGS, newMatch, tableFor, timeOut } from '../src/core/rules';
import { resolvePool } from '../src/core/pool8';

afterEach(() => setLang(DEFAULT_LANG));

describe('languages', () => {
  it('starts in Ukrainian', () => expect(lang()).toBe('uk'));

  it('counts correctly in each language', () => {
    expect([1, 2, 5, 11, 21, 24].map((n) => balls(n).uk)).toEqual(['1 куля', '2 кулі', '5 куль', '11 куль', '21 куля', '24 кулі']);
    expect([1, 3, 12].map((n) => points(n).ru)).toEqual(['1 очко', '3 очка', '12 очков']);
    expect([1, 2].map((n) => points(n).en)).toEqual(['1 point', '2 points']);
  });

  it('shows one shot in the language of each player', () => {
    const m = newMatch({ ...DEFAULT_SETTINGS, game: 'pool8' }, 0);
    m.frame.pool = { groups: [null, null], broken: true };
    const n = resolvePool(m, { firstHit: null, potted: [0], cushions: 0 } as never, m.frame.balls, tableFor(m.settings));
    const text = JSON.parse(JSON.stringify(n.lastShot!.text));
    const seen = (['uk', 'ru', 'en'] as const).map((l) => { setLang(l); return read(text); });
    expect(seen).toEqual([
      'Фол: промах повз усі кулі, биток у лузі. Биток з руки.',
      'Фол: промах мимо всех шаров, биток в лузе. Биток с руки.',
      'Foul: no ball hit, cue ball potted. Ball in hand.',
    ]);
    setLang('en');
    expect(read(timeOut(newMatch({ ...DEFAULT_SETTINGS, game: 'snooker' }, 0)).lastShot!.text)).toBe('Out of time. Penalty: 4 points.');
  });

  it('survives nonsense from the network', () => {
    for (const x of [null, undefined, 'text', 5, {}, { uk: 7 }]) expect(read(x as never)).toBe('');
    expect(glue('A', null, say(' б', ' в', ' c')).en).toBe('A c');
  });
});
