// Remembers the table you are at, so that closing the browser, or the phone closing it for you,
// does not lose your seat or the table itself.

import type { SavedTable } from './session';

interface Seat { code: string; id: string; saved?: SavedTable }

const HOSTING = 'baize.hosting';
const TABLE = 'baize.table';
/** When a page sitting at that table was last running. */
const ALIVE = 'baize.table.alive';
const KEEP_MS = 6 * 3600_000;

function load<T>(store: () => Storage, key: string): T | null {
  try { return JSON.parse(store().getItem(key) ?? 'null') as T | null; } catch { return null; }
}
function save(store: () => Storage, key: string, value: unknown) {
  try { store().setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
}
function drop(store: () => Storage, key: string) {
  try { store().removeItem(key); } catch { /* storage blocked */ }
}
const tab = () => sessionStorage;
const device = () => localStorage;

const idle = () => Date.now() - (load<number>(device, ALIVE) ?? 0);

let memoryId = '';
/** Per tab, so two tabs in one browser count as two people; survives reloads of that tab. */
export function clientId(): string {
  let id = '';
  try { id = sessionStorage.getItem('baize.clientId') ?? ''; } catch { /* storage blocked */ }
  if (!id) id = memoryId || Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  become(id);
  return id;
}
function become(id: string) {
  memoryId = id;
  try { sessionStorage.setItem('baize.clientId', id); } catch { /* storage blocked */ }
}

/** Note the seat this page holds; `saved` is the whole table, if this page hosts it. */
export function remember(code: string, saved?: SavedTable) {
  const id = clientId();
  if (saved) save(tab, HOSTING, saved);
  const other = load<Seat>(device, TABLE);
  if (other && other.id !== id && idle() < 4000) return; // another open tab is playing
  save(device, TABLE, { code, id, saved } satisfies Seat);
  save(device, ALIVE, Date.now());
}

export function stillHere() {
  if (load<Seat>(device, TABLE)?.id === clientId()) save(device, ALIVE, Date.now());
}

/** Left on purpose: nothing to come back to. */
export function forget() {
  drop(tab, HOSTING);
  if (load<Seat>(device, TABLE)?.id === clientId()) drop(device, TABLE);
}

/** The table this device was at, if it is recent enough to offer again. */
export function lastTable(): string | null {
  const s = load<Seat>(device, TABLE);
  return s?.code && idle() < KEEP_MS ? s.code : null;
}

/**
 * Take back the seat held at this table. Returns the table itself if it was hosted here. Opening
 * the link while another tab is still playing there makes a new person, unless `force`.
 */
export function recall(code: string, force = false): SavedTable | null {
  const here = load<SavedTable>(tab, HOSTING);
  if (here?.code === code) return here;
  const s = load<Seat>(device, TABLE);
  if (s?.code !== code || idle() > KEEP_MS || (!force && idle() < 4000)) return null;
  become(s.id);
  if (s.saved) save(tab, HOSTING, s.saved);
  return s.saved ?? null;
}
