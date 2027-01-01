// The client side of a room: what the UI talks to, whether the host is this browser or a friend's.

import { tr } from '../core/i18n';
import { makeCode, type ClientMsg, type HostMsg, type Profile, type RoomState } from './protocol';
import { HostRoom } from './host';
import { hostOnline, joinOnline, type OnlineHost } from './peer';
import { clientId } from './seat';
import { loopbackPair, type Link } from './transport';
import { chairCount, type MatchSettings, type MatchState, type Seat } from '../core/rules';
import { BOT_ID, type BotLevel } from '../core/ai';

type Handler = (msg: HostMsg) => void;

/** Silence after which a guest takes the connection for dead. */
const DEAD_MS = 10_000;
const RETRY_MS = 2000;
const MAX_TRIES = 200;
const PARTING_MS = 300;

/** How a guest gets a lost connection back. */
export interface Rejoin {
  connect(signal: AbortSignal): Promise<Link>;
  hello(): ClientMsg;
}

export class Session {
  you = '';
  room: RoomState | null = null;
  match: MatchState | null = null;
  /** The host said goodbye: the table is gone for good. */
  over = false;
  /** Proves to the broker that a reopened table is the same one. Hosts only. */
  token = '';
  private handlers = new Set<Handler>();
  private closeHandlers = new Set<() => void>();
  private downHandlers = new Set<() => void>();
  private closedByUs = false;
  private link!: Link;
  private heard = Date.now();
  private recovering = false;
  private beat: ReturnType<typeof setInterval> | null = null;
  private stop = new AbortController();

  constructor(link: Link, readonly host: HostRoom | null, private cleanup: () => void, private rejoin?: Rejoin) {
    this.attach(link);
    if (rejoin) this.keepAlive();
  }

  private attach(link: Link) {
    this.link = link;
    this.recovering = false;
    this.heard = Date.now();
    link.onMessage = (raw) => {
      const msg = raw as HostMsg;
      this.heard = Date.now();
      if (msg.t === 'pong') return;
      if (msg.t === 'closed') { this.over = true; link.close(); return; }
      if (msg.t === 'welcome') { this.you = msg.you; this.room = msg.room; this.match = msg.match; }
      if (msg.t === 'room') { this.room = msg.room; if (msg.room.status === 'lobby') this.match = null; }
      if (msg.t === 'match') this.match = msg.match;
      if (msg.t === 'shot') this.match = msg.result;
      for (const h of this.handlers) h(msg);
    };
    link.onClose = () => {
      if (this.closedByUs || this.recovering) return;
      if (this.rejoin && !this.over) void this.recover(this.rejoin);
      else this.gone();
    };
  }

  private gone() {
    if (this.beat) clearInterval(this.beat);
    for (const h of this.closeHandlers) h();
  }

  /** Nothing tells a phone that its connection died while the page was frozen, so ask. */
  private keepAlive() {
    let last = Date.now(), n = 0;
    this.beat = setInterval(() => {
      const now = Date.now();
      const slept = now - last > 3000;
      last = now;
      if (slept) this.heard = Math.max(this.heard, now - DEAD_MS + 3000);
      if (slept || ++n % 3 === 0) this.link.send({ t: 'ping' } satisfies ClientMsg);
      if (!this.recovering && now - this.heard > DEAD_MS) this.link.close();
    }, 1000);
  }

  /** Keep knocking until the host, whose phone may be asleep too, answers. */
  private async recover(rejoin: Rejoin) {
    this.recovering = true;
    for (const h of this.downHandlers) h();
    for (let i = 0; i < MAX_TRIES && !this.closedByUs; i++) {
      try {
        const link = await rejoin.connect(this.stop.signal);
        if (this.closedByUs) { link.close(); return; }
        this.attach(link);
        this.send(rejoin.hello());
        return;
      } catch { await new Promise((r) => setTimeout(r, RETRY_MS)); }
    }
    if (!this.closedByUs) this.gone();
  }

  get isHost() { return !!this.host; }

  on(h: Handler) { this.handlers.add(h); return () => { this.handlers.delete(h); }; }
  onClose(h: () => void) { this.closeHandlers.add(h); return () => { this.closeHandlers.delete(h); }; }

  /** The connection dropped and is being restored; a welcome message means it is back. */
  onDown(h: () => void) { this.downHandlers.add(h); return () => { this.downHandlers.delete(h); }; }

  send(msg: ClientMsg) { this.link.send(msg); }

  /** Chairs this browser controls. Pass-and-play controls every chair. */
  myChairs(): number[] {
    const r = this.room;
    if (!r) return [];
    const n = chairCount(r.settings);
    if (r.kind === 'local') return r.seats.slice(0, n).flatMap((s, i) => (!s || s === BOT_ID ? [] : [i]));
    return r.seats.slice(0, n).flatMap((s, i) => (s === this.you ? [i] : []));
  }

  /** Sides (0 or 1) this browser plays for. */
  mySides(): Seat[] {
    return [...new Set(this.myChairs().map((c) => (c % 2) as Seat))];
  }

  leave() {
    if (this.closedByUs) return;
    this.closedByUs = true;
    this.stop.abort();
    if (this.beat) clearInterval(this.beat);
    this.host?.destroy();
    const link = this.link;
    if (this.rejoin) {
      link.send({ t: 'bye' } satisfies ClientMsg);
      setTimeout(() => link.close(), PARTING_MS);
    } else link.close();
    this.cleanup();
    this.handlers.clear();
    this.closeHandlers.clear();
    this.downHandlers.clear();
  }
}

function attachLocal(host: HostRoom, profile: Profile, cleanup: () => void): Session {
  const [hostEnd, clientEnd] = loopbackPair();
  host.addLink(hostEnd, true);
  const s = new Session(clientEnd, host, cleanup);
  s.send({ t: 'hello', clientId: host.room.hostId, profile });
  return s;
}

/** Practice, pass-and-play or a game against the computer, on this device only. */
export function createLocal(profile: Profile, settings: MatchSettings, second?: Profile, bot?: BotLevel): Session {
  const id = clientId();
  const host = new HostRoom('LOCAL', id, 'local', settings);
  if (settings.mode === 'practice') host.seatLocal([id, null, null, null]);
  else if (bot) {
    host.seatLocal([id, null, null, null]);
    host.addBot(bot);
  } else host.seatLocal([id, 'local-2', null, null], second ?? { name: tr('Гравець 2', 'Игрок 2', 'Player 2'), avatar: '🐼', cue: 'ebony' });
  const s = attachLocal(host, profile, () => {});
  queueMicrotask(() => host.start());
  return s;
}

export interface SavedTable { code: string; room: RoomState; match: MatchState | null; token?: string }

/**
 * Open a private online table. Retries with a fresh code if one is taken. With `saved`, reopens
 * the same code (after a reload) so friends can reconnect with the link they already have.
 */
export async function createOnline(profile: Profile, settings: MatchSettings, saved?: SavedTable, signal?: AbortSignal): Promise<Session> {
  const id = clientId();
  const token = saved?.token ?? makeCode() + makeCode();
  let lastErr: unknown;
  for (let attempt = 0; attempt < (saved ? 6 : 4); attempt++) {
    signal?.throwIfAborted();
    const code = saved ? saved.code : makeCode();
    const host = new HostRoom(code, id, 'online', settings);
    if (saved) host.restore(saved.room, saved.match);
    let online: OnlineHost;
    try {
      online = await hostOnline(code, (l) => host.addLink(l), 15000, signal, token);
    } catch (e) {
      host.destroy();
      if (signal?.aborted || (e as { type?: string }).type !== 'unavailable-id') throw e;
      lastErr = e;
      // The broker can hold a reloaded host's old id for a few seconds.
      if (saved) await new Promise((r) => setTimeout(r, 2500));
      continue;
    }
    if (signal?.aborted) { host.destroy(); online.close(); signal.throwIfAborted(); }
    // The goodbye to the guests goes out first.
    const s = attachLocal(host, profile, () => setTimeout(() => online.close(), PARTING_MS + 100));
    s.token = token;
    return s;
  }
  throw lastErr ?? new Error('could not open a table');
}

export async function joinRoom(code: string, profile: () => Profile, signal?: AbortSignal): Promise<Session> {
  const c = await joinOnline(code, 15000, signal);
  if (signal?.aborted) { c.close(); signal.throwIfAborted(); }
  const id = clientId();
  const hello = (): ClientMsg => ({ t: 'hello', clientId: id, profile: profile() });
  const s = new Session(c.link, null, () => {}, { hello, connect: async (stop) => (await joinOnline(code, 10000, stop)).link });
  s.send(hello());
  return s;
}
