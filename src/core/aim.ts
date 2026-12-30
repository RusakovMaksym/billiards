// Ray-casts the cue ball along the aim line to draw the guide: ghost ball, object ball path,
// and the cue ball's deflection.

import { makeWorld, step, strike, type Ball, type ShotParams, type SimEvent } from './physics';
import { sweepPoint, sweepSegment } from './sweep';
import type { TableGeometry } from './table';

export interface AimPrediction {
  kind: 'ball' | 'cushion' | 'none';
  /** Where the cue ball centre will be at contact. */
  gx: number; gy: number;
  ballId: number | null;
  /** Object ball direction (unit) for ball hits. */
  ox: number; oy: number;
  /** Cue ball direction after contact (unit, may be zero for a full hit). */
  cx: number; cy: number;
  /** 0 (thin) .. 1 (full ball). */
  fullness: number;
}

export function predictAim(table: TableGeometry, balls: Ball[], fromX: number, fromY: number, dx: number, dy: number, cueId = 0): AimPrediction {
  const R = table.R;
  let best = Infinity;
  let res: AimPrediction = { kind: 'none', gx: fromX + dx * 4000, gy: fromY + dy * 4000, ballId: null, ox: 0, oy: 0, cx: dx, cy: dy, fullness: 0 };

  for (const b of balls) {
    if (!b.on || b.id === cueId) continue;
    const t = sweepPoint(fromX - b.x, fromY - b.y, dx, dy, 2 * R);
    if (t === null || t >= best) continue;
    best = t;
    const gx = fromX + dx * t, gy = fromY + dy * t;
    let ox = b.x - gx, oy = b.y - gy;
    const ol = Math.sqrt(ox * ox + oy * oy) || 1;
    ox /= ol; oy /= ol;
    const dot = dx * ox + dy * oy;
    let cx = dx - ox * dot, cy = dy - oy * dot;
    const cl = Math.sqrt(cx * cx + cy * cy);
    if (cl > 1e-6) { cx /= cl; cy /= cl; } else { cx = 0; cy = 0; }
    res = { kind: 'ball', gx, gy, ballId: b.id, ox, oy, cx, cy, fullness: dot };
  }

  for (const s of table.segments) {
    const t = sweepSegment(fromX, fromY, dx, dy, R, s.ax, s.ay, s.bx, s.by);
    if (t === null || t >= best) continue;
    best = t;
    const gx = fromX + dx * t, gy = fromY + dy * t;
    // Reflect around the contact normal.
    const ex = s.bx - s.ax, ey = s.by - s.ay;
    const len2 = ex * ex + ey * ey;
    let u = ((gx - s.ax) * ex + (gy - s.ay) * ey) / len2;
    u = Math.max(0, Math.min(1, u));
    let nx = gx - (s.ax + ex * u), ny = gy - (s.ay + ey * u);
    const nl = Math.sqrt(nx * nx + ny * ny) || 1;
    nx /= nl; ny /= nl;
    const vn = dx * nx + dy * ny;
    res = { kind: 'cushion', gx, gy, ballId: null, ox: 0, oy: 0, cx: dx - 2 * vn * nx, cy: dy - 2 * vn * ny, fullness: 0 };
  }
  return res;
}

/**
 * Where the cue ball really goes after its first contact, for a shot of this strength and spin:
 * the direction to the point `reach` mm further on, or zero if it stops where it hits. Null if the
 * shot is too soft to hit anything.
 */
export function cueDeflection(table: TableGeometry, balls: Ball[], p: AimPrediction, shot: ShotParams, reach: number): { x: number; y: number } | null {
  if (p.kind === 'none') return null;
  const cueId = shot.ball ?? 0;
  const w = makeWorld(table, balls.filter((b) => b.id === cueId || b.id === p.ballId));
  strike(w, shot);
  const cue = w.balls.find((b) => b.id === cueId)!;
  const out: SimEvent[] = [];
  let x = 0, y = 0, touched = false;
  for (let i = 0; i < 4000 && cue.on && (cue.vx || cue.vy); i++) {
    out.length = 0;
    step(w, out);
    const contact = out.some((e) => e.type !== 'pot');
    if (contact && touched) break; // the next contact is another story
    if (contact) {
      touched = true;
      // The object ball has done its part; it must not come back off a cushion into the cue ball.
      for (const b of w.balls) if (b !== cue) b.on = false;
    }
    x = cue.x - p.gx; y = cue.y - p.gy;
    if (touched && x * x + y * y >= reach * reach) break;
  }
  const d = Math.sqrt(x * x + y * y);
  if (!touched) return null;
  // Stopped dead: there is no direction to draw.
  return d >= table.R * 0.5 ? { x: x / d, y: y / d } : { x: 0, y: 0 };
}
