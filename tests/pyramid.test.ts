import { describe, expect, it } from 'vitest';
import { cueDeflection, predictAim } from '../src/core/aim';
import { planShot } from '../src/core/ai';
import { makeWorld, simulate, step, strike, type Ball } from '../src/core/physics';
import { canPlaceCue, canStrike, DEFAULT_SETTINGS, newMatch, resolveShot, tableFor, timeOut, type MatchState } from '../src/core/rules';

const settings = { ...DEFAULT_SETTINGS, game: 'pyramid' as const };
const table = tableFor(settings);
const R = table.R;
const fresh = () => newMatch(settings, 0);
const play = (m: MatchState, firstHit: number | null, potted: number[]) =>
  resolveShot(m, { firstHit, potted }, m.frame.balls.map((b) => (potted.includes(b.id) ? { ...b, on: false } : b)));
const on = (m: MatchState) => m.frame.balls.filter((b) => b.on).length;

describe('pyramid table', () => {
  it('is bigger, with bigger balls and tighter pockets than pool', () => {
    const pool = tableFor({ ...settings, game: 'pool8' });
    expect(table.L).toBeGreaterThan(pool.L);
    expect(R).toBeGreaterThan(pool.R);
    const spare = (t: typeof table, i: number) => 2 * t.pockets[i].half - 2 * t.R;
    expect(spare(table, 0)).toBeCloseTo(11, 5);
    expect(spare(table, 4)).toBeCloseTo(20, 5);
    expect(spare(pool, 0)).toBeGreaterThan(3 * spare(table, 0));
    for (const p of table.pockets) expect(p.hr).toBeGreaterThan(R);
  });

  it('takes a well struck ball in every pocket and rejects a poor one', () => {
    for (const pk of table.pockets) {
      const shoot = (off: number) => {
        const x = pk.mx - pk.nx * 500 - pk.ny * off, y = pk.my - pk.ny * 500 + pk.nx * off;
        const blank = { vx: 0, vy: 0, sx: 0, sy: 0, side: 0, on: true, kind: 'pool' as const };
        const balls: Ball[] = [{ ...blank, id: 0, x: x - pk.nx * 300, y: y - pk.ny * 300 }, { ...blank, id: 1, x, y }];
        return simulate(makeWorld(table, balls), { dx: pk.nx, dy: pk.ny, power: 0.4, spinX: 0, spinY: 0 }).potted.includes(1);
      };
      expect(shoot(0)).toBe(true);
      expect(shoot(4)).toBe(true);
      expect(shoot(30)).toBe(false);
    }
  });
});

describe('free pyramid rules', () => {
  it('starts with sixteen balls and only the cue ball to break with', () => {
    const m = fresh();
    expect(on(m)).toBe(16);
    expect(m.frame.hand).toBe('kitchen');
    expect(canPlaceCue(table, m.frame.balls, m.frame.balls[0].x, m.frame.balls[0].y, 'kitchen')).toBe(true);
    expect([canStrike(m, 0), canStrike(m, 5)]).toEqual([true, false]);
  });

  it('then lets any ball on the table strike, and nothing else', () => {
    const m = play(fresh(), 1, [3]);
    expect([0, 5, 3, 16, -1, 1.5, '5', undefined].map((id) => canStrike(m, id))).toEqual([true, true, false, false, false, false, false, false]);
    expect(canStrike(newMatch({ ...settings, game: 'pool8' }, 0), 5)).toBe(false);
  });

  it('counts every potted ball, the cue ball too, and the shooter goes on', () => {
    let m = play(fresh(), 1, [3, 0]);
    expect(m.frame.scores).toEqual([2, 0]);
    expect([m.frame.turn, m.frame.ballInHand, on(m)]).toEqual([0, false, 14]);
    m = play(m, 4, []);
    expect(m.frame.turn).toBe(1);
  });

  it('gives back the potted balls and one from the shelf when nothing is hit', () => {
    let m = play(fresh(), 1, [3, 4]);
    m = play(m, null, [7]);
    expect(m.lastShot!.foul).toBeTruthy();
    expect(m.frame.scores).toEqual([1, 0]);
    expect([m.frame.turn, on(m)]).toEqual([1, 15]);
    m = play(m, null, []);
    expect(m.frame.scores).toEqual([1, 0]); // an empty shelf owes nothing
    for (const a of m.frame.balls) for (const b of m.frame.balls) if (a.on && b.on && a.id < b.id) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(2 * R);
  });

  it('replays a break that missed, and treats the clock as a foul', () => {
    let m = play(fresh(), null, [0]);
    expect([m.frame.turn, m.frame.ballInHand, m.frame.pyramid!.broken, on(m)]).toEqual([1, true, false, 16]);
    m = timeOut(play(m, 1, [2]));
    expect([m.frame.scores[1], m.frame.turn]).toEqual([0, 0]);
  });

  it('is won by the first to eight', () => {
    let m = play(fresh(), 1, [1, 2, 3, 4, 5, 6, 7]);
    expect(m.frame.over).toBe(false);
    m = play(m, 8, [9]);
    expect([m.frame.over, m.frame.winner, m.over, m.frame.scores[0]]).toEqual([true, 0, true, 8]);
  });

  it('ends practice when one ball is left', () => {
    let m = newMatch({ ...settings, mode: 'practice' }, 0);
    m = play(m, 1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);
    expect(m.frame.over).toBe(false);
    m = play(m, 0, [15]);
    expect(m.frame.over).toBe(true);
  });
});

describe('any ball can strike', () => {
  it('draws the same line that the struck ball follows', () => {
    const m = play(fresh(), 1, []);
    const balls = m.frame.balls.map((b) => ({ ...b, on: b.id === 5 || b.id === 9 || b.id === 0, x: b.id === 5 ? 600 : b.id === 9 ? 1300 : 2300, y: b.id === 5 ? 500 : b.id === 9 ? 530 : 1100 }));
    const shot = { dx: 1, dy: 0, power: 0.7, spinX: 0, spinY: 0, ball: 5 };
    const p = predictAim(table, balls, 600, 500, 1, 0, 5);
    expect(p.ballId).toBe(9);
    expect(cueDeflection(table, balls, p, shot, 150)).toBeTruthy();
    const w = makeWorld(table, balls);
    strike(w, shot);
    while (w.record.firstHit === null) step(w);
    expect(w.record.firstHit).toBe(9);
    const v = w.balls[9], l = Math.hypot(v.vx, v.vy);
    expect(v.vx / l).toBeCloseTo(p.ox, 3);
    expect(v.vy / l).toBeCloseTo(p.oy, 3);
  });

  it('is used by the computer, which can finish a frame', async () => {
    let m = fresh(), shots = 0;
    const used = new Set<number>();
    while (!m.frame.over && shots < 150) {
      const plan = await planShot(m, 'medium');
      expect(canStrike(m, plan.params.ball ?? 0)).toBe(true);
      used.add(plan.params.ball ?? 0);
      const start = m.frame.balls.map((b) => ({ ...b }));
      if (m.frame.ballInHand) Object.assign(start[0], { x: plan.cueX, y: plan.cueY });
      const w = makeWorld(table, start);
      m = resolveShot(m, simulate(w, plan.params), w.balls);
      shots++;
      expect(on(m) + m.frame.scores[0] + m.frame.scores[1]).toBe(16);
    }
    expect(m.frame.over).toBe(true);
    expect(used.size).toBeGreaterThan(2);
  }, 120_000);
});
