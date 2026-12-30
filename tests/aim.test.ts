import { describe, expect, it } from 'vitest';
import { cueDeflection, predictAim } from '../src/core/aim';
import { rackPool } from '../src/core/pool8';
import { buildTable } from '../src/core/table';
import { makeWorld, step, strike, type Ball } from '../src/core/physics';

const table = buildTable(undefined, 'pool8');
const R = table.R;
const ball = (id: number, x: number, y: number): Ball => ({ id, kind: id ? 'pool' : 'cue', n: id || undefined, x, y, vx: 0, vy: 0, sx: 0, sy: 0, side: 0, on: true });
const deg = (ax: number, ay: number, bx: number, by: number) => Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by)) * 180 / Math.PI;

/** Play the shot until the cue ball first touches something; report what really happened. */
function play(balls: Ball[], dx: number, dy: number, power: number) {
  const w = makeWorld(table, balls);
  strike(w, { dx, dy, power, spinX: 0, spinY: 0 });
  for (let i = 0; i < 5000; i++) {
    const out: any[] = [];
    step(w, out);
    const e = out.find((x) => (x.type === 'ball' && (x.a === 0 || x.b === 0)) || (x.type === 'cushion' && x.id === 0) || (x.type === 'pot' && x.id === 0));
    if (e) return { e, w };
    if (!w.balls[0].vx && !w.balls[0].vy) return null;
  }
  return null;
}

describe('the aiming line tells the truth', () => {
  for (const power of [0.3, 0.6, 1]) {
    it(`hits the drawn ball and sends it along the drawn line at ${power * 100}% power`, () => {
      let worst = 0, missed = 0;
      // From a nearly full hit to the thinnest graze, from several distances.
      for (const dist of [200, 517, 903]) for (let cut = -0.995; cut < 1; cut += 0.013) {
        const cue = ball(0, 500, 500), obj = ball(1, 500 + dist, 500);
        const a = Math.asin((cut * 2 * R) / dist);
        const dx = Math.cos(a), dy = Math.sin(a);
        const p = predictAim(table, [cue, obj], cue.x, cue.y, dx, dy);
        expect(p.ballId).toBe(1);
        const r = play([cue, obj], dx, dy, power);
        if (!r || r.e.type !== 'ball') { missed++; continue; }
        worst = Math.max(worst, deg(p.ox, p.oy, r.w.balls[1].vx, r.w.balls[1].vy));
      }
      expect(missed).toBe(0);
      expect(worst).toBeLessThan(0.05);
    });
  }

  it('draws the way the cue ball really leaves a ball or a cushion, spin included', () => {
    for (const spinY of [-0.8, 0, 0.8]) for (const power of [0.3, 0.8]) for (const [dx, dy] of [[0.8, 0.6], [0.99, Math.sqrt(1 - 0.99 ** 2)]]) {
      const balls = [ball(0, 600, 300), ball(1, 600 + dx * 400 + dy * 30, 300 + dy * 400 - dx * 30)];
      for (const set of [balls, balls.slice(0, 1)]) {
        const shot = { dx, dy, power, spinX: 0.4, spinY };
        const p = predictAim(table, set, 600, 300, dx, dy);
        const drawn = cueDeflection(table, set, p, shot, 150);
        const w = makeWorld(table, set);
        strike(w, shot);
        let hit = false, x = 0, y = 0;
        for (let i = 0; i < 5000; i++) {
          const out: any[] = [];
          step(w, out);
          const cueHit = out.some((e) => (e.type === 'ball' && (e.a === 0 || e.b === 0)) || (e.type === 'cushion' && e.id === 0));
          if (cueHit && hit) break;
          hit ||= cueHit;
          x = w.balls[0].x - p.gx; y = w.balls[0].y - p.gy;
          if (hit && Math.hypot(x, y) >= 150) break;
        }
        // A soft draw shot can run out before it gets there.
        expect(drawn === null).toBe(!hit);
        if (!drawn) continue;
        if (!drawn.x && !drawn.y) expect(Math.hypot(x, y)).toBeLessThan(R);
        else expect(deg(drawn.x, drawn.y, x, y)).toBeLessThan(0.01);
      }
    }
  });

  it('never draws the cue ball coming back from a plain full hit', () => {
    const set = [ball(0, 900, 495), ball(1, 1400, 495.5)];
    for (const power of [0.3, 0.5, 1]) {
      const p = predictAim(table, set, 900, 495, 1, 0);
      expect(cueDeflection(table, set, p, { dx: 1, dy: 0, power, spinX: 0, spinY: 0 }, 150)!.x).toBeGreaterThanOrEqual(0);
    }
  });

  it('sees a ball or a cushion the cue ball is already touching', () => {
    const p = predictAim(table, [ball(0, 500, 500), ball(1, 500 + 2 * R, 500)], 500, 500, 1, 0);
    expect(p.ballId).toBe(1);
    expect(p.gx).toBeCloseTo(500);
    expect(predictAim(table, [ball(0, 500, R)], 500, R, 0, -1)).toMatchObject({ kind: 'cushion', gy: R });
    // Playing away from a touching ball is not a hit.
    expect(predictAim(table, [ball(0, 500, 500), ball(1, 500 + 2 * R, 500)], 500, 500, -1, 0).ballId).toBeNull();
  });

  it('never lets balls end a step inside each other, even on a full-power break', () => {
    const w = makeWorld(table, rackPool(table, () => 0.5));
    strike(w, { dx: 1, dy: 0, power: 1, spinX: 0, spinY: 0 });
    for (let i = 0; i < 3000; i++) {
      step(w);
      const on = w.balls.filter((b) => b.on);
      for (const a of on) for (const b of on) if (a.id < b.id) expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(2 * R - 1.5);
    }
  });
});
