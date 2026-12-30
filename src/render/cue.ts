// One cue, painted once: the 3D cue on the table and the one on the power bar share this artwork.

const LEN = 1450; // mm, tip to bumper

function noise(seed: number) {
  let a = seed;
  return () => { a = (a * 16807) % 2147483647; return a / 2147483647; };
}

/** The unrolled surface: x goes once round the cue, y runs from the tip (0) to the bumper. */
export function paintCue(ctx: CanvasRenderingContext2D, W: number, H: number) {
  const y = (mm: number) => (mm / LEN) * H;
  const rnd = noise(41);
  const band = (a: number, b: number, fill: string) => { ctx.fillStyle = fill; ctx.fillRect(0, y(a), W, y(b) - y(a)); };
  /** Metal ring: bright in the middle, dark at both edges, so it reads as a raised band. */
  const ring = (a: number, b: number, light = '#ffe9a8', mid = '#d3a044', dark = '#5d3a0c') => {
    const g = ctx.createLinearGradient(0, y(a), 0, y(b));
    g.addColorStop(0, dark); g.addColorStop(0.25, mid); g.addColorStop(0.5, light); g.addColorStop(0.75, mid); g.addColorStop(1, dark);
    ctx.fillStyle = g; ctx.fillRect(0, y(a), W, y(b) - y(a));
  };
  const grain = (a: number, b: number, color: string, n: number, alpha: number) => {
    for (let i = 0; i < n; i++) {
      ctx.globalAlpha = alpha * (0.3 + rnd() * 0.7);
      ctx.strokeStyle = color;
      ctx.lineWidth = W * (0.004 + rnd() * 0.014);
      const x = rnd() * W, from = a + rnd() * (b - a) * 0.7, len = (b - a) * (0.15 + rnd() * 0.5);
      ctx.beginPath();
      ctx.moveTo(x, y(from));
      ctx.quadraticCurveTo(x + (rnd() - 0.5) * W * 0.06, y(from + len / 2), x, y(Math.min(b, from + len)));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };
  /** Sharp splice points, four round the cue; wrapped so the pattern has no seam. */
  const points = (base: number, tip: number, half: number, color: string, shift = 0) => {
    ctx.fillStyle = color;
    for (let k = -1; k <= 4; k++) {
      const x = ((k + 0.5 + shift) * W) / 4;
      ctx.beginPath();
      ctx.moveTo(x - half * W, y(base)); ctx.lineTo(x, y(tip)); ctx.lineTo(x + half * W, y(base));
      ctx.fill();
    }
  };
  const diamonds = (mm: number, w: number, h: number, color: string, shift = 0) => {
    ctx.fillStyle = color;
    for (let k = -1; k <= 4; k++) {
      const x = ((k + 0.5 + shift) * W) / 4;
      ctx.beginPath();
      ctx.moveTo(x, y(mm - h)); ctx.lineTo(x + w * W, y(mm)); ctx.lineTo(x, y(mm + h)); ctx.lineTo(x - w * W, y(mm));
      ctx.fill();
    }
  };

  // Chalked leather tip, ivory ferrule, black collar.
  band(0, 12, '#3f7fd0');
  band(12, 42, '#fbf6e9');
  band(42, 50, '#17130f');
  // Maple shaft, warming towards the joint.
  const shaft = ctx.createLinearGradient(0, y(50), 0, y(760));
  shaft.addColorStop(0, '#f3dcab'); shaft.addColorStop(0.6, '#e8c888'); shaft.addColorStop(1, '#d9ae68');
  ctx.fillStyle = shaft; ctx.fillRect(0, y(50), W, y(760) - y(50));
  grain(50, 760, '#8d5a22', 90, 0.32);
  // Joint.
  ring(760, 772); band(772, 790, '#100c0a'); ring(790, 796, '#ffffff', '#c9ced6', '#4b5058'); band(796, 814, '#100c0a'); ring(814, 826);
  // Rosewood forearm with layered points: ivory, green veneer, ebony.
  const rose = ctx.createLinearGradient(0, y(826), 0, y(1090));
  rose.addColorStop(0, '#9a3f1c'); rose.addColorStop(1, '#5f1f0f');
  ctx.fillStyle = rose; ctx.fillRect(0, y(826), W, y(1090) - y(826));
  grain(826, 1090, '#2b0b04', 80, 0.55);
  points(1090, 846, 0.118, '#f6e7c4');
  points(1090, 862, 0.1, '#1f7a5a');
  points(1090, 878, 0.084, '#14100e');
  points(1090, 985, 0.06, '#f6e7c4', 0.5);
  points(1090, 1000, 0.044, '#a3221c', 0.5);
  diamonds(1035, 0.03, 15, '#ffd97a');
  // Linen wrap between two rings.
  ring(1090, 1102); band(1102, 1262, '#1b1e26');
  for (let mm = 1102; mm < 1262; mm += 4) {
    for (let k = 0; k < 14; k++) {
      ctx.fillStyle = rnd() < 0.3 ? '#8d8b86' : rnd() < 0.5 ? '#3c414e' : '#14161d';
      ctx.fillRect(((k + (mm % 8 ? 0.5 : 0)) * W) / 14, y(mm), W / 20, y(2.4));
    }
  }
  ring(1262, 1274);
  // Butt sleeve: ebony with inlaid windows.
  band(1274, 1400, '#1a120f');
  grain(1274, 1400, '#6a3a22', 40, 0.4);
  diamonds(1337, 0.105, 50, '#ffd97a'); diamonds(1337, 0.086, 41, '#8f1d1a'); diamonds(1337, 0.036, 17, '#fff3d6');
  diamonds(1337, 0.022, 24, '#f6e7c4', 0.5);
  ring(1400, 1414, '#ffffff', '#c9ced6', '#4b5058');
  band(1414, 1450, '#0c0c0e');
}

/** The cue seen from the side, tip up: for the power bar. */
export function cueCanvas(cssW: number, cssH: number): HTMLCanvasElement {
  const k = 3;
  const skin = document.createElement('canvas');
  skin.width = 96; skin.height = cssH * k;
  paintCue(skin.getContext('2d')!, skin.width, skin.height);
  const c = document.createElement('canvas');
  c.width = cssW * k; c.height = cssH * k;
  const ctx = c.getContext('2d')!;
  const shade = document.createElement('canvas');
  shade.width = 64; shade.height = 1;
  const sg = shade.getContext('2d')!;
  const g = sg.createLinearGradient(0, 0, 64, 0);
  g.addColorStop(0, 'rgba(0,0,0,.62)'); g.addColorStop(0.24, 'rgba(0,0,0,.08)'); g.addColorStop(0.36, 'rgba(255,255,255,.42)');
  g.addColorStop(0.5, 'rgba(255,255,255,0)'); g.addColorStop(0.76, 'rgba(0,0,0,.2)'); g.addColorStop(1, 'rgba(0,0,0,.72)');
  sg.fillStyle = g; sg.fillRect(0, 0, 64, 1);
  for (let row = 0; row < c.height; row++) {
    // Whole pixels only: fractions leave stray slivers down the edges.
    const x = Math.round(c.width * 0.24 * (1 - row / c.height));
    const w = c.width - 2 * x;
    ctx.drawImage(skin, 12, row, 48, 1, x, row, w, 1); // the half of the surface that faces you
    ctx.drawImage(shade, 0, 0, 64, 1, x, row, w, 1);
  }
  return c;
}
