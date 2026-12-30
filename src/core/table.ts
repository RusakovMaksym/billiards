// Table geometry for a full-size snooker table or a 9-foot pool table. All units are millimetres.
// Origin is the top-left corner of the playing surface; the baulk (or head) end is on the left.

/** Snooker balls by colour; every pool or pyramid ball is 'pool' and carries its number on `Ball.n`. */
export type BallKind = 'cue' | 'red' | 'yellow' | 'green' | 'brown' | 'blue' | 'pink' | 'black' | 'pool';

export type Game = 'snooker' | 'pool8' | 'pyramid';
export const GAMES: readonly Game[] = ['pool8', 'pyramid', 'snooker'];

export type SnookerColour = 'yellow' | 'green' | 'brown' | 'blue' | 'pink' | 'black';

/** Where the cue ball may be placed when it is in hand. */
export type HandZone = 'D' | 'kitchen' | 'table';

export const COLOR_ORDER: BallKind[] = ['yellow', 'green', 'brown', 'blue', 'pink', 'black'];

export const BALL_VALUE: Record<BallKind, number> = {
  cue: 0, red: 1, yellow: 2, green: 3, brown: 4, blue: 5, pink: 6, black: 7, pool: 0,
};

export const TABLE_LENGTH = 3569;
export const TABLE_WIDTH = 1778;
export const BASE_BALL_RADIUS = 26.25;
export const BAULK_X = 737;
export const D_RADIUS = 292;

/** A 7-foot pool table with full-size 2 1/4 inch balls: they look bigger, which is what a phone needs. */
export const POOL_LENGTH = 1981;
export const POOL_WIDTH = 991;
export const POOL_BALL_RADIUS = 28.575;

/** Pyramid on a 9-foot bed rather than a 12-foot one, so its 68 mm balls stay big on a phone. */
export const PYRAMID_LENGTH = 2540;
export const PYRAMID_WIDTH = 1270;
export const PYRAMID_BALL_RADIUS = 34;

/** From the cushion nose to the outer edge of the table, and the part of it that is cushion. */
export const RAIL = 109;
export const CUSHION = 40;
/** The metal rim round each pocket. It ends flush with the outer edge of the rail. */
export const RIM = 4;

/** Physical knobs that "mutators" in the lobby can change. */
export interface TableTuning {
  /** Multiplies pocket mouth width. 1 = regulation. */
  pocketScale: number;
  /** Multiplies ball radius. 1 = regulation. */
  ballScale: number;
  /** Multiplies cloth friction. Lower = faster ("ice") cloth. */
  friction: number;
  /** Cushion coefficient of restitution. */
  cushionBounce: number;
}

export const DEFAULT_TUNING: TableTuning = { pocketScale: 1, ballScale: 1, friction: 1, cushionBounce: 0.78 };

export interface Segment { ax: number; ay: number; bx: number; by: number }

export interface Pocket {
  /** Middle of the pocket mouth (between the two jaw noses). */
  mx: number; my: number;
  /** Unit vector pointing out of the table through the mouth. */
  nx: number; ny: number;
  /** Half-width of the mouth. */
  half: number;
  /** A ball whose centre passes this far beyond the mouth line drops. */
  drop: number;
  /** Where the hole is drawn. */
  hx: number; hy: number; hr: number;
}

export interface TableGeometry {
  game: Game;
  L: number; W: number; R: number;
  segments: Segment[];
  pockets: Pocket[];
  spots: Record<SnookerColour, { x: number; y: number }>;
  dCenter: { x: number; y: number };
  dRadius: number;
  /** Snooker: the baulk line. Pool: the head string (the kitchen is behind it). */
  baulkX: number;
  /** Pool: where the apex ball of the rack sits. */
  footSpot: { x: number; y: number };
  tuning: TableTuning;
}

export function buildTable(tuning: TableTuning = DEFAULT_TUNING, game: Game = 'snooker'): TableGeometry {
  // `corner`: from the corner to where each cushion ends, so the mouth is corner * sqrt(2) wide.
  // `middle`: half the middle mouth. Pool is generous. Pyramid leaves a ball 11 mm to spare in the
  // corners and 20 mm in the middle; a tournament table leaves about 5 and 15.
  const { L, W, baseR, corner, middle } = {
    snooker: { L: TABLE_LENGTH, W: TABLE_WIDTH, baseR: BASE_BALL_RADIUS, corner: 64, middle: 48 },
    pool8: { L: POOL_LENGTH, W: POOL_WIDTH, baseR: POOL_BALL_RADIUS, corner: 76, middle: 59 },
    pyramid: { L: PYRAMID_LENGTH, W: PYRAMID_WIDTH, baseR: PYRAMID_BALL_RADIUS, corner: 79 / Math.SQRT2, middle: 44 },
  }[game];
  const R = baseR * tuning.ballScale;
  const c = corner * tuning.pocketScale;
  const m = middle * tuning.pocketScale;
  const jaw = 2.6 * baseR;
  const s2 = Math.SQRT1_2;

  const segments: Segment[] = [];
  const seg = (ax: number, ay: number, bx: number, by: number) => segments.push({ ax, ay, bx, by });

  // Long cushions (top and bottom), split by the middle pockets.
  seg(c, 0, L / 2 - m, 0);
  seg(L / 2 + m, 0, L - c, 0);
  seg(c, W, L / 2 - m, W);
  seg(L / 2 + m, W, L - c, W);
  // Short cushions.
  seg(0, c, 0, W - c);
  seg(L, c, L, W - c);

  // Corner jaws run parallel to the pocket's diagonal, out of the table.
  const corners: Array<[number, number, number, number]> = [
    [0, 0, -1, -1], [L, 0, 1, -1], [0, W, -1, 1], [L, W, 1, 1],
  ];
  const pockets: Pocket[] = [];
  for (const [cx, cy, sx, sy] of corners) {
    const ax = cx - sx * c, ay = cy; // end of long cushion
    const bx = cx, by = cy - sy * c; // end of short cushion
    const ox = sx * s2, oy = sy * s2;
    seg(ax, ay, ax + ox * jaw, ay + oy * jaw);
    seg(bx, by, bx + ox * jaw, by + oy * jaw);
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    // The hole is set back into the rail, behind the mouth, and never reaches past the outer edge.
    const hr = c * 0.8, back = Math.min(c * 0.38, RAIL - RIM - hr);
    const hx = cx + sx * back, hy = cy + sy * back;
    pockets.push({
      mx, my, nx: ox, ny: oy, half: (c * Math.SQRT2) / 2,
      drop: Math.max(R * 0.55, (c / 2 + back) * Math.SQRT2 - hr + R * 0.5),
      hx, hy, hr,
    });
  }
  // Middle pockets sit wholly inside the rail; their jaws narrow from the mouth down to the hole.
  const mr = Math.min(m * (game === 'pyramid' ? 0.92 : 0.79), (RAIL - RIM) / 2), mb = mr;
  for (const [y, sy] of [[0, -1], [W, 1]] as const) {
    const flare = -(m - mr - 2) / CUSHION;
    const n = Math.sqrt(flare * flare + 1);
    seg(L / 2 - m, y, L / 2 - m - (flare / n) * jaw, y + (sy / n) * jaw);
    seg(L / 2 + m, y, L / 2 + m + (flare / n) * jaw, y + (sy / n) * jaw);
    pockets.push({
      mx: L / 2, my: y, nx: 0, ny: sy, half: m, drop: R * 0.35,
      hx: L / 2, hy: y + sy * mb, hr: mr,
    });
  }

  const cy = W / 2;
  if (game !== 'snooker') {
    const head = L / 4;
    const foot = { x: (L * 3) / 4, y: cy };
    return {
      game, L, W, R, segments, pockets, tuning,
      baulkX: head,
      footSpot: foot,
      dCenter: { x: head, y: cy },
      dRadius: 0,
      // Snooker spots are unused in pool; keep them on the cloth's centre line.
      spots: { yellow: foot, green: foot, brown: { x: head, y: cy }, blue: { x: L / 2, y: cy }, pink: foot, black: foot },
    };
  }
  return {
    game, L, W, R, segments, pockets, tuning,
    baulkX: BAULK_X,
    footSpot: { x: (L * 3) / 4, y: cy },
    dCenter: { x: BAULK_X, y: cy },
    dRadius: D_RADIUS,
    spots: {
      // Seen from the baulk end looking up the table, yellow is on the left (top of the screen).
      yellow: { x: BAULK_X, y: cy - D_RADIUS },
      green: { x: BAULK_X, y: cy + D_RADIUS },
      brown: { x: BAULK_X, y: cy },
      blue: { x: L / 2, y: cy },
      pink: { x: (L * 3) / 4, y: cy },
      black: { x: L - 324, y: cy },
    },
  };
}

/** True if (x, y) is a legal place for the cue ball when it is "in hand" in the D. */
export function inD(t: TableGeometry, x: number, y: number): boolean {
  if (x > t.baulkX) return false;
  const dx = x - t.dCenter.x, dy = y - t.dCenter.y;
  return dx * dx + dy * dy <= t.dRadius * t.dRadius && x >= t.R;
}

/** Clamp a point into the D. */
export function clampToD(t: TableGeometry, x: number, y: number): { x: number; y: number } {
  let px = Math.min(x, t.baulkX);
  let py = y;
  const dx = px - t.dCenter.x, dy = py - t.dCenter.y;
  const d = Math.sqrt(dx * dx + dy * dy);
  const max = t.dRadius - 0.5;
  if (d > max) {
    px = t.dCenter.x + (dx / d) * max;
    py = t.dCenter.y + (dy / d) * max;
  }
  return { x: Math.max(px, t.R + 0.5), y: py };
}

/** True if the cue ball may be placed at (x, y) when in hand in `zone` (other balls aside). */
export function inZone(t: TableGeometry, zone: HandZone, x: number, y: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (zone === 'D') return inD(t, x, y);
  if (y < t.R || y > t.W - t.R || x < t.R || x > t.L - t.R) return false;
  return zone === 'table' || x <= t.baulkX;
}

/** Clamp a point into the zone where the cue ball may be placed. */
export function clampToZone(t: TableGeometry, zone: HandZone, x: number, y: number): { x: number; y: number } {
  if (zone === 'D') return clampToD(t, x, y);
  const maxX = zone === 'kitchen' ? t.baulkX : t.L - t.R - 0.5;
  return {
    x: Math.min(maxX, Math.max(t.R + 0.5, x)),
    y: Math.min(t.W - t.R - 0.5, Math.max(t.R + 0.5, y)),
  };
}
