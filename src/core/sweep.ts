// When does a moving ball first touch something? The physics and the aiming line both ask here, so
// what is drawn is what happens. Only + - * / and sqrt: the answer is the same in every browser.

/** Distance along the unit vector (dx, dy) until a ball at (px, py) touches the segment, or null. */
export function sweepSegment(px: number, py: number, dx: number, dy: number, R: number, ax: number, ay: number, bx: number, by: number): number | null {
  let best: number | null = null;
  const ex = bx - ax, ey = by - ay;
  const len = Math.sqrt(ex * ex + ey * ey);
  const tx = ex / len, ty = ey / len;
  // Normal facing the start point.
  let nx = -ty, ny = tx;
  const side = (px - ax) * nx + (py - ay) * ny;
  if (side < 0) { nx = -nx; ny = -ny; }
  const approach = dx * nx + dy * ny;
  if (approach < -1e-9) {
    // A ball already resting against the cushion touches it at once.
    const t = Math.max(0, (Math.abs(side) - R) / -approach);
    const proj = (px + dx * t - ax) * tx + (py + dy * t - ay) * ty;
    if (proj >= 0 && proj <= len) best = t;
  }
  for (let i = 0; i < 2; i++) {
    const t = sweepPoint(px - (i ? bx : ax), py - (i ? by : ay), dx, dy, R);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

/** Distance along the unit vector until a point at offset (fx, fy) from the target is `reach` away. */
export function sweepPoint(fx: number, fy: number, dx: number, dy: number, reach: number): number | null {
  const b = fx * dx + fy * dy;
  if (b >= -1e-9) return null; // moving away, or past it
  const c = fx * fx + fy * fy - reach * reach;
  if (c <= 0) return 0;
  const disc = b * b - c;
  return disc < 0 ? null : -b - Math.sqrt(disc);
}
