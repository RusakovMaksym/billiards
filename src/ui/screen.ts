/**
 * The screen the interface is laid out on. iPhones give a web page no way to lock the orientation,
 * so during play on a phone held upright the whole page is turned a quarter instead: the table
 * always lies along the long side. Sizes in CSS are container units of <body> for the same reason.
 */
const PHONE = 520;

let probe: HTMLElement | null = null;
let wanted = false;
/** 1: the page is turned clockwise, -1: counter-clockwise, 0: as the browser shows it. */
let turn = 0;
/** Which way the phone was last held sideways, so that standing it up leaves the picture in place. */
let side = 1;
const listeners = new Set<() => void>();

function layout() {
  const w = probe!.offsetWidth, h = probe!.offsetHeight;
  if (w > h) {
    const angle = screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0;
    if (angle === 90) side = 1;
    else if (angle === 270 || angle === -90) side = -1;
  }
  turn = wanted && h > w && w <= PHONE ? side : 0;
  const { classList, style } = document.body;
  classList.toggle('turned', turn !== 0);
  classList.toggle('turned-left', turn < 0);
  style.setProperty('--screen-w', `${w}px`);
  style.setProperty('--screen-h', `${h}px`);
}

function update() {
  layout();
  for (const f of listeners) f();
}

/** Calls back whenever the real size or the notch margins change; returns the unsubscribe. */
export function onScreen(f: () => void): () => void {
  if (!probe) {
    // The resize event can come before an iPhone has finished turning, with no second one after.
    // An element that fills the screen reports the size it really ended up with.
    probe = document.createElement('div');
    probe.className = 'screen-probe';
    probe.setAttribute('aria-hidden', 'true');
    document.documentElement.append(probe);
    new ResizeObserver(update).observe(probe);
    window.addEventListener('resize', update);
  }
  listeners.add(f);
  return () => { listeners.delete(f); };
}

/** Keep the page sideways on a phone, however it is held. */
export function keepSideways(on: boolean) {
  wanted = on;
  if (probe) layout();
}

/** A point of the glass in the element's own coordinates, from its top left corner. */
export function pointIn(el: Element, p: { clientX: number; clientY: number }): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  if (turn > 0) return { x: p.clientY - r.top, y: r.right - p.clientX };
  if (turn < 0) return { x: r.bottom - p.clientY, y: p.clientX - r.left };
  return { x: p.clientX - r.left, y: p.clientY - r.top };
}
