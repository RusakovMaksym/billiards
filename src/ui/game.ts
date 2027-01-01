// The table screen: draws the match, turns pointer input into shots, plays shots back, and shows
// the scoreboard, controls, chat, reactions and end-of-frame cards.

import { cueDeflection, predictAim, type AimPrediction } from '../core/aim';
import { BOT_ID } from '../core/ai';
import type { Ball, ShotParams } from '../core/physics';
import {
  activeChair, ballOn, canPlaceCue, canStrike, isDoubles, onLabel, pointsRemaining, rack, sequenceTarget, tableFor,
  type MatchState, type Seat,
} from '../core/rules';
import { groupOf } from '../core/pool8';
import { cap, gameName, points, raceTo, read, tr } from '../core/i18n';
import { clampToZone, type HandZone, type TableGeometry } from '../core/table';
import { sfx, setVolume, unlockAudio } from '../audio/sound';
import { Orientations, ShotAnimator } from '../game/animator';
import type { AimState, HostMsg, Member } from '../net/protocol';
import type { Session } from '../net/session';
import { prefs, savePrefs } from '../prefs';
import { MAX_PULL_MM, Renderer3D, type CueDraw, type Frame, type PotAnim } from '../render/renderer3d';
import { BALL_COLORS, poolColor } from '../render/themes';
import { h, toast } from './dom';
import { remember } from '../net/seat';
import { keepSideways, onScreen, pointIn } from './screen';
import { icon, type IconName } from './icons';
import { cueCanvas } from '../render/cue';
import { buildLobby } from './lobby';
import { maybeShowHowTo, openProfile } from './profile';
import { mountDialog } from './dialog';
import { REPO_URL, shareResult } from './sharecard';

const REACTIONS = ['👏', '🔥', '😮', '😂', '😬', '🫡'];

interface PendingResult { match: MatchState; clockDeadline: number | null }

export interface GameHooks {
  leave(): void;
  reconnect?(): void;
}

export class GameView {
  readonly root: HTMLElement;
  private canvas: HTMLCanvasElement;
  private renderer: Renderer3D;
  private table: TableGeometry;
  private tableKey = '';
  match: MatchState | null = null;

  private queue: Array<{ msg: Extract<HostMsg, { t: 'match' | 'shot' }>; receivedAt: number }> = [];
  private anim: ShotAnimator | null = null;
  private animDelayUntil = 0;
  private pending: PendingResult | null = null;
  private replay: ShotAnimator | null = null;
  private replayEndAt = 0;
  private replayOrients = new Orientations();
  private lastShot: { start: Ball[]; params: ShotParams } | null = null;
  private orients = new Orientations();
  private pots: PotAnim[] = [];

  // Local aim.
  private dx = 1;
  private dy = 0;
  private pull = 0;
  private spinX = 0;
  private spinY = 0;
  /** The ball this player is about to strike: always the cue ball, except in pyramid. */
  private striker = 0;
  private place: { x: number; y: number } | null = null;
  private drag: 'place' | 'aim' | 'power-bar' | null = null;
  private dragStart = { x: 0, y: 0 };
  private awaitingEcho = 0;
  private strike: { t0: number; cue: CueDraw; power: number; hit: boolean } | null = null;
  private lastAimSent = 0;
  private aimDirty = false;
  private myTurnKey = '';

  // Someone else's live cue (an online opponent or the computer).
  private remote: { seat: number; aim: AimState; shown: { dx: number; dy: number; pull: number } } | null = null;

  private clockDeadline: number | null = null;
  private raf = 0;
  private lastT = 0;
  private unsub: Array<() => void> = [];
  private unread = 0;

  // DOM
  private topbar!: HTMLElement;
  private boardEl!: HTMLElement;
  private sides!: [HTMLElement, HTMLElement];
  private midEl!: HTMLElement;
  private statusEl!: HTMLElement;
  private commentaryEl!: HTMLElement;
  private powerRail!: HTMLElement;
  private aimRail!: HTMLElement;
  private powerEl!: HTMLElement;
  private wheelEl!: HTMLElement;
  private spinEl!: HTMLElement;
  private spinPad!: HTMLElement;
  private trayEl!: HTMLElement;
  private scrimEl!: HTMLElement;
  private lobbyEl: HTMLElement | null = null;
  private lobbyTab: 'players' | 'rules' = 'players';
  private chatEl!: HTMLElement;
  private chatLog!: HTMLElement;
  private chatBtn!: HTMLButtonElement;
  private menuEl!: HTMLElement;
  private reactEl!: HTMLElement;
  private hudEls: HTMLElement[] = [];
  private inLobby = false;
  private commentaryTimer: ReturnType<typeof setTimeout> | null = null;
  private overlayKind = '';
  private overlayCleanup: (() => void) | null = null;
  private wheelOffset = 0;

  constructor(private session: Session, private hooks: GameHooks) {
    const settings = session.room?.settings ?? prefs().lastSettings;
    this.table = tableFor(settings);
    this.root = h('div.game');
    this.canvas = h('canvas.table', { 'aria-label': tr('Більярдний стіл', 'Бильярдный стол', 'Billiards table') }) as HTMLCanvasElement;
    this.root.append(this.canvas);
    this.renderer = new Renderer3D(this.canvas, this.table, settings.tableTheme);
    this.buildHud();
    setVolume(prefs().sound);

    this.unsub.push(session.on((m) => this.onMessage(m)));
    this.unsub.push(session.onClose(() => this.lost()));
    this.unsub.push(session.onDown(() => this.reconnecting()));
    this.bindInput();
    this.unsub.push(onScreen(this.onResize));
    window.addEventListener('keydown', this.onKey);
  }

  mount(parent: HTMLElement) {
    parent.append(this.root);
    this.onResize();
    if (this.session.room) this.onRoom();
    if (this.session.match) this.applyMatch(this.session.match, null);
    this.lastT = performance.now();
    this.raf = requestAnimationFrame(this.tick);
  }

  destroy() {
    this.closeOverlay();
    cancelAnimationFrame(this.raf);
    this.unsub.forEach((u) => u());
    keepSideways(false);
    window.removeEventListener('keydown', this.onKey);
    if (this.commentaryTimer) clearTimeout(this.commentaryTimer);
    this.renderer.dispose();
    this.root.remove();
  }

  // ===========================================================================================
  // Messages

  private onMessage(m: HostMsg) {
    switch (m.t) {
      case 'welcome':
      case 'room':
        if (m.t === 'welcome' && this.overlayKind === 'lost') this.closeOverlay();
        this.onRoom();
        if (m.t === 'welcome' && m.match) this.queue.push({ msg: { t: 'match', match: m.match, clockMs: null }, receivedAt: performance.now() });
        break;
      case 'match':
      case 'shot':
        this.queue.push({ msg: m, receivedAt: performance.now() });
        break;
      case 'aim': {
        if (this.myChairs().includes(m.seat)) break;
        const shown = this.remote?.seat === m.seat ? this.remote.shown : { dx: m.aim.dx, dy: m.aim.dy, pull: 0 };
        this.remote = { seat: m.seat, aim: m.aim, shown };
        break;
      }
      case 'chat':
        this.addChat(m.name, m.text);
        if (this.chatEl.hidden && m.from !== this.session.you) {
          this.unread++;
          this.updateChatBadge();
          toast(`${m.name}: ${m.text}`, 3200);
        }
        break;
      case 'react':
        this.floatReaction(m.from, m.name, m.emoji);
        break;
      case 'notice':
        toast(read(m.text));
        this.addChat('', read(m.text));
        break;
    }
    this.saveHosting();
  }

  private saveHosting() {
    const s = this.session;
    if (!s.isHost || s.room?.kind !== 'online') return;
    remember(s.room.code, { code: s.room.code, room: s.host!.room, match: s.host!.match, token: s.token });
  }

  private onRoom() {
    const room = this.session.room!;
    this.topbar.querySelector('.room-kind')!.textContent = `${gameName(room.settings.game)} / ${room.kind === 'online' ? tr(`Стіл ${room.code}`, `Стол ${room.code}`, `Table ${room.code}`) : room.settings.mode === 'practice' ? tr('Тренування', 'Тренировка', 'Practice') : room.members.some((m) => m.id === BOT_ID) ? tr('З комп’ютером', 'С компьютером', 'Vs computer') : tr('На одному телефоні', 'На одном телефоне', 'One phone')}`;
    const key = JSON.stringify([room.settings.game, room.settings.tableTheme, room.settings.mutators]);
    if (room.status === 'lobby') {
      this.match = null;
      this.queue = [];
      this.anim = this.replay = null;
      this.pending = null;
      this.lastShot = null;
      this.pots = [];
      this.strike = null;
      this.remote = null;
      this.place = null;
      this.drag = null;
      this.pull = this.spinX = this.spinY = 0;
      this.awaitingEcho = 0;
      this.clockDeadline = null;
      this.closeOverlay();
      if (key !== this.tableKey) this.setTable(tableFor(room.settings), room.settings.tableTheme, key);
      this.showLobby();
    } else {
      this.lobbyEl?.remove();
      this.lobbyEl = null;
    }
    const lobby = room.status === 'lobby';
    for (const el of this.hudEls) el.hidden = lobby;
    if (this.inLobby !== lobby) {
      this.inLobby = lobby;
      this.onResize();
      if (!lobby) maybeShowHowTo();
    } else if (!lobby && !this.hudShown) {
      this.hudShown = true;
      maybeShowHowTo();
    }
    this.root.classList.toggle('solo', room.kind === 'local');
    this.updateHud();
    if (this.overlayKind === 'match') this.showEndCard();
  }
  private hudShown = false;

  private showLobby() {
    const fresh = buildLobby(this.session, {
      leave: () => this.hooks.leave(),
      tab: this.lobbyTab,
      selectTab: (tab) => { this.lobbyTab = tab; this.showLobby(); this.lobbyEl?.querySelector<HTMLElement>(`#lobby-${tab}-tab`)?.focus(); },
      preview: (s) => {
        const key = JSON.stringify([s.game, s.tableTheme, s.mutators]);
        if (key !== this.tableKey) this.setTable(tableFor(s), s.tableTheme, key);
      },
    });
    if (this.lobbyEl) this.lobbyEl.replaceWith(fresh);
    else this.root.append(fresh);
    // Keep the scroll position when the lobby re-renders.
    if (this.lobbyEl) fresh.querySelector('.lobby-content')!.scrollTop = this.lobbyEl.querySelector('.lobby-content')!.scrollTop;
    this.lobbyEl = fresh;
  }

  private setTable(t: TableGeometry, theme: string, key: string) {
    this.table = t;
    this.tableKey = key;
    this.renderer.setTable(t, theme);
  }

  private processQueue(now: number) {
    while (!this.anim && !this.replay && this.queue.length) {
      const { msg: m, receivedAt } = this.queue.shift()!;
      const clockMs = m.clockMs === null ? null : Math.max(0, m.clockMs - (now - receivedAt));
      if (m.t === 'match') this.applyMatch(m.match, clockMs);
      else this.startShot({ ...m, clockMs }, now);
    }
  }

  private startShot(m: Extract<HostMsg, { t: 'shot' }>, now: number) {
    this.awaitingEcho = 0;
    const local = this.strike && !this.strike.hit && now - this.strike.t0 < 1500;
    if (!local) {
      // Show the other player's cue going through.
      const cue = m.start[m.params.ball ?? 0];
      const pull = this.remote?.shown.pull ?? 0.4;
      this.strike = {
        t0: now, power: m.params.power, hit: false,
        cue: { x: cue.x, y: cue.y, dx: m.params.dx, dy: m.params.dy, pull: Math.max(pull, 0.2), skin: this.skinFor(this.match ? activeChair(this.match) : 0), alpha: 1, spinX: m.params.spinX, spinY: m.params.spinY },
      };
    }
    // The balls start moving the instant the tip arrives.
    this.animDelayUntil = Math.max(now, this.strike!.t0 + strokeTimes(this.strike!.power).contact);
    this.anim = new ShotAnimator(this.table, m.start, m.params, this.orients, {
      onImpact: (i) => this.renderer.impact(i.kind, i.x, i.y, i.speed),
    });
    this.pots = this.anim.pots;
    this.pending = { match: m.result, clockDeadline: m.clockMs === null ? null : now + m.clockMs };
    this.lastShot = { start: m.start, params: m.params };
    this.remote = null;
    this.place = null;
    this.updateHud();
  }

  private applyMatch(m: MatchState, clockMs: number | null) {
    const prev = this.match;
    this.match = m;
    const key = JSON.stringify([m.settings.game, m.settings.tableTheme, m.settings.mutators]);
    this.canvas.setAttribute('aria-label', m.settings.game === 'pyramid' ? tr('Стіл для піраміди', 'Стол для пирамиды', 'Pyramid table') : m.settings.game === 'pool8' ? tr('Стіл для пулу', 'Стол для пула', 'Pool table') : tr('Стіл для снукеру', 'Стол для снукера', 'Snooker table'));
    if (key !== this.tableKey) this.setTable(tableFor(m.settings), m.settings.tableTheme, key);
    this.clockDeadline = clockMs !== null ? performance.now() + clockMs : null;

    const newShot = !prev || prev.seq !== m.seq;
    if (newShot && m.lastShot && (!prev || prev.lastShot !== m.lastShot)) {
      const ls = m.lastShot;
      if (ls.text) this.say(read(ls.text), !!ls.foul);
      if (ls.foul) sfx.foul();
    }
    if (prev && (prev.frameNo !== m.frameNo || (prev.over && !m.over))) {
      this.lastShot = null;
      this.pots = [];
      this.closeOverlay();
      this.orients = new Orientations();
      this.say(tr(`Партія ${m.frameNo}. Розбиває ${this.nameOf(m.frame.turn)}.`, `Партия ${m.frameNo}. Разбивает ${this.nameOf(m.frame.turn)}.`, `Frame ${m.frameNo}. ${this.nameOf(m.frame.turn)} to break.`), false);
    }

    if (m.frame.over || m.over) this.showEndCard();
    else if (this.overlayKind === 'frame' || this.overlayKind === 'match') this.closeOverlay();

    const d = m.frame.decision;
    if (d && this.controls(d.seat)) this.showDecision();
    else if (this.overlayKind === 'decision') this.closeOverlay();

    // Prepare a fresh turn.
    const turnKey = `${m.frameNo}:${m.seq}:${m.frame.turn}`;
    if (this.canShoot() && turnKey !== this.myTurnKey) {
      this.myTurnKey = turnKey;
      const prevTurn = prev?.frame.turn;
      this.pull = 0;
      this.spinX = 0;
      this.spinY = 0;
      if (!canStrike(m, this.striker)) this.striker = m.frame.balls.find((b) => canStrike(m, b.id))?.id ?? 0;
      if (!m.frame.pyramid?.broken) this.striker = 0;
      else if (!this.chooseHinted) {
        this.chooseHinted = true;
        toast(tr('Бити можна будь-якою кулею: торкніться її, щоб обрати.', 'Бить можно любым шаром: коснитесь его, чтобы выбрать.', 'You can strike any ball: tap one to choose it.'), 5000);
      }
      this.place = m.frame.ballInHand ? { x: m.frame.balls[0].x, y: m.frame.balls[0].y } : null;
      if (!prev || prevTurn !== m.frame.turn || m.frame.pyramid || this.session.room?.kind === 'local') this.aimAtBallOn();
      if (prev && prevTurn !== m.frame.turn) sfx.turn();
      this.renderSpin();
    }
    this.updateHud();
  }

  // ===========================================================================================
  // Turn helpers

  private myChairs(): number[] { return this.session.myChairs(); }

  /** True if this browser plays for the given side. */
  private controls(side: Seat) { return this.session.mySides().includes(side); }

  canShoot(): boolean {
    const m = this.match;
    return !!m && this.session.room?.status === 'playing' && !this.anim && !this.replay && !m.frame.over && !m.over &&
      !m.frame.decision && this.myChairs().includes(activeChair(m)) && !this.awaitingEcho && this.queue.length === 0;
  }

  /** Where the cue ball may go when in hand. */
  private zone(): HandZone {
    return this.match?.frame.hand ?? 'D';
  }

  private cuePos(): { x: number; y: number } {
    if (this.place) return this.place;
    const c = this.match!.frame.balls[this.striker] ?? this.match!.frame.balls[0];
    return { x: c.x, y: c.y };
  }

  private aimAtBallOn() {
    const m = this.match!;
    const c = this.cuePos();
    let best: Ball | null = null;
    let bd = Infinity;
    for (const b of m.frame.balls) {
      if (b.id === this.striker || !ballOn(m, b)) continue;
      const d = (b.x - c.x) ** 2 + (b.y - c.y) ** 2;
      if (d < bd) { bd = d; best = b; }
    }
    if (best) this.setAimTo(best.x, best.y);
  }

  private setAimTo(x: number, y: number) {
    const c = this.cuePos();
    const dx = x - c.x, dy = y - c.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < 5) return;
    this.dx = dx / d;
    this.dy = dy / d;
    this.aimDirty = true;
  }

  private rotateAim(rad: number) {
    const c = Math.cos(rad), s = Math.sin(rad);
    const dx = this.dx * c - this.dy * s;
    const dy = this.dx * s + this.dy * c;
    const l = Math.sqrt(dx * dx + dy * dy);
    this.dx = dx / l;
    this.dy = dy / l;
    this.aimDirty = true;
  }

  private shoot() {
    const m = this.match;
    if (!m || !this.canShoot()) return;
    if (this.pull < 0.03) return;
    let cueX: number | undefined, cueY: number | undefined;
    if (m.frame.ballInHand) {
      const p = this.cuePos();
      if (!canPlaceCue(this.table, m.frame.balls, p.x, p.y, this.zone())) {
        toast(this.zone() === 'D' ? tr('Поставте биток у сектор D, не торкаючись інших куль.', 'Поставьте биток в сектор D, не касаясь других шаров.', 'Place the cue ball in the D, clear of other balls.') : this.zone() === 'kitchen' ? tr('Поставте биток за лінію, не торкаючись інших куль.', 'Поставьте биток за линию, не касаясь других шаров.', 'Place the cue ball behind the line, clear of other balls.') : tr('Поставте биток так, щоб він не торкався інших куль.', 'Поставьте биток так, чтобы он не касался других шаров.', 'Place the cue ball clear of other balls.'));
        this.pull = 0;
        this.renderPower();
        return;
      }
      cueX = p.x; cueY = p.y;
    }
    const params: ShotParams = { dx: this.dx, dy: this.dy, power: this.pull, spinX: this.spinX, spinY: this.spinY, ball: this.striker };
    const c = this.cuePos();
    this.strike = { t0: performance.now(), power: this.pull, hit: false, cue: { x: c.x, y: c.y, dx: this.dx, dy: this.dy, pull: this.pull, skin: this.skinFor(activeChair(m)), alpha: 1, spinX: this.spinX, spinY: this.spinY } };
    this.session.send({ t: 'shot', seq: m.seq, params, cueX, cueY });
    this.awaitingEcho = performance.now();
    this.pull = 0;
    this.renderPower();
  }

  private skinFor(chair: number): string {
    return this.memberAt(chair)?.cue ?? 'maple';
  }

  private memberAt(chair: number): Member | undefined {
    const r = this.session.room;
    const id = r?.seats[chair];
    return r?.members.find((x) => x.id === id);
  }

  /** Chairs that make up a side: one in singles, two in doubles. */
  private chairsOf(side: Seat): number[] {
    const s = this.match?.settings ?? this.session.room?.settings;
    return s && isDoubles(s) ? [side, side + 2] : [side];
  }

  /** "Ann" in singles, "Ann & Bob" in doubles. */
  private nameOf(side: Seat): string {
    return this.chairsOf(side).map((c) => this.memberAt(c)?.name ?? tr(`Гравець ${c + 1}`, `Игрок ${c + 1}`, `Player ${c + 1}`)).join(' & ');
  }

  private playerName(chair: number): string {
    return this.memberAt(chair)?.name ?? tr(`Гравець ${chair + 1}`, `Игрок ${chair + 1}`, `Player ${chair + 1}`);
  }

  // ===========================================================================================
  // Loop

  private tick = (now: number) => {
    this.raf = requestAnimationFrame(this.tick);
    const dt = Math.min(0.05, (now - this.lastT) / 1000);
    this.lastT = now;

    this.processQueue(now);
    if (this.awaitingEcho && now - this.awaitingEcho > 6000) {
      this.awaitingEcho = 0;
      toast(tr('Удар не дійшов до столу. Спробуйте ще раз.', 'Удар не дошёл до стола. Попробуйте ещё раз.', 'The shot did not reach the table. Try again.'));
    }

    let balls: Ball[];
    let pots = this.pots;
    if (this.replay) {
      if (now > this.animDelayUntil) this.replay.advance(dt, now);
      balls = this.replay.world.balls;
      pots = this.replay.pots;
      if (this.replay.done) {
        if (!this.replayEndAt) this.replayEndAt = now + 900;
        else if (now > this.replayEndAt) { this.replay = null; this.replayEndAt = 0; this.updateHud(); }
      }
    } else if (this.anim) {
      if (now > this.animDelayUntil && this.anim.advance(dt, now)) {
        this.anim = null;
        const p = this.pending;
        this.pending = null;
        if (p) this.applyMatch(p.match, p.clockDeadline === null ? null : Math.max(0, p.clockDeadline - now));
      }
      balls = this.anim ? this.anim.world.balls : this.match?.frame.balls ?? [];
    } else if (this.match) {
      balls = this.match.frame.balls;
    } else {
      balls = this.lobbyBalls();
    }

    // Cue ball in hand: show it where it is being placed.
    if (this.place && this.canShoot()) {
      balls = balls.map((b) => (b.id === 0 ? { ...b, x: this.place!.x, y: this.place!.y, on: true } : b));
    } else if (this.remote?.aim.cueX !== undefined && this.match?.frame.ballInHand && !this.anim) {
      const a = this.remote.aim;
      balls = balls.map((b) => (b.id === 0 ? { ...b, x: a.cueX!, y: a.cueY!, on: true } : b));
    }

    let cue: CueDraw | null = null;
    let guide: Frame['guide'] = null;
    const mode = this.match?.settings.aimGuide ?? 'full';
    const stroke = this.strike ? strokeAt(this.strike.cue.pull, this.strike.power, now - this.strike.t0) : null;
    if (this.strike && stroke) {
      cue = { ...this.strike.cue, offsetMm: stroke.offset, alpha: stroke.alpha };
      if (stroke.hit && !this.strike.hit) {
        this.strike.hit = true;
        const c0 = this.strike.cue;
        this.renderer.strikeFx(c0.x, c0.y, c0.dx, c0.dy, this.strike.power);
      }
    } else if (this.canShoot()) {
      const c = this.cuePos();
      cue = { x: c.x, y: c.y, dx: this.dx, dy: this.dy, pull: this.pull, skin: this.skinFor(activeChair(this.match!)), alpha: 1, spinX: this.spinX, spinY: this.spinY };
      const pred = this.aimPrediction(balls, c.x, c.y);
      guide = { mode, from: c, dx: this.dx, dy: this.dy, pred, wrong: this.wrongBall(balls, pred) };
      this.sendAim(now);
    } else if (this.remote && this.match && !this.anim && !this.replay && this.remote.seat === activeChair(this.match)) {
      const r = this.remote;
      const k = 1 - Math.pow(0.0005, dt);
      r.shown.dx += (r.aim.dx - r.shown.dx) * k;
      r.shown.dy += (r.aim.dy - r.shown.dy) * k;
      r.shown.pull += (r.aim.pull - r.shown.pull) * k;
      const l = Math.sqrt(r.shown.dx ** 2 + r.shown.dy ** 2) || 1;
      const c = balls[r.aim.ball ?? 0] ?? balls[0];
      cue = { x: c.x, y: c.y, dx: r.shown.dx / l, dy: r.shown.dy / l, pull: r.shown.pull, skin: this.skinFor(r.seat), alpha: 1, spinX: r.aim.spinX, spinY: r.aim.spinY };
      if (mode !== 'off') {
        const pred = predictAim(this.table, balls, c.x, c.y, cue.dx, cue.dy, c.id);
        guide = { mode: mode === 'full' ? 'ghost' : mode, from: c, dx: cue.dx, dy: cue.dy, pred, wrong: this.wrongBall(balls, pred) };
      }
    }

    const placing = this.place && this.canShoot() ? { valid: canPlaceCue(this.table, this.match!.frame.balls, this.place.x, this.place.y, this.zone()), zone: this.zone() } : null;
    const orients = this.replay ? this.replayOrients : this.orients;
    this.renderer.setMode('overview');
    this.renderer.draw({ balls, pots, now, cue, guide, placing, chosen: this.match?.frame.pyramid?.broken && cue && !stroke ? { x: cue.x, y: cue.y } : null, labels: prefs().ballLabels, orient: (id) => orients.get(id), moving: (!!this.anim && now > this.animDelayUntil + 280) || !!this.replay });
    this.updateClock(now);
    const can = this.canShoot();
    if (can !== this.lastCan) { this.lastCan = can; this.updateHud(); }
  };
  private lastCan = false;

  /** The guide for this player's own shot, redone only when something about the shot changes. */
  private aimPrediction(balls: Ball[], x: number, y: number): AimPrediction {
    const key = [this.match!.seq, this.striker, x, y, this.dx, this.dy, this.pull, this.spinX, this.spinY, this.tableKey].join();
    if (this.aimCache?.key !== key) {
      const pred = predictAim(this.table, balls, x, y, this.dx, this.dy, this.striker);
      // Before the bar is touched, assume a medium shot.
      const power = this.pull >= 0.03 ? this.pull : 0.5;
      const real = cueDeflection(this.table, balls, pred, { dx: this.dx, dy: this.dy, power, spinX: this.spinX, spinY: this.spinY, ball: this.striker }, 150);
      if (real) { pred.cx = real.x; pred.cy = real.y; }
      this.aimCache = { key, pred };
    }
    return this.aimCache.pred;
  }
  private aimCache: { key: string; pred: AimPrediction } | null = null;

  /** The ball the cue ball would hit first, if hitting it is a foul. */
  private wrongBall(balls: Ball[], pred: AimPrediction): number | null {
    const b = pred.ballId === null ? undefined : balls[pred.ballId];
    return b && !ballOn(this.match!, b) ? b.id : null;
  }

  private lobbyBalls(): Ball[] {
    const s = this.session.room?.settings;
    if (!s) return [];
    const key = JSON.stringify([s.reds, s.mutators.miniBalls, this.tableKey]);
    if (this.lobbyCache?.key !== key) this.lobbyCache = { key, balls: rack(s, this.table) };
    return this.lobbyCache.balls;
  }
  private lobbyCache: { key: string; balls: Ball[] } | null = null;

  private sendAim(now: number) {
    if (!this.aimDirty || now - this.lastAimSent < 70 || this.session.room?.kind !== 'online') return;
    this.aimDirty = false;
    this.lastAimSent = now;
    const p = this.place;
    this.session.send({ t: 'aim', aim: { dx: this.dx, dy: this.dy, pull: this.pull, spinX: this.spinX, spinY: this.spinY, cueX: p?.x, cueY: p?.y, ball: this.striker } });
  }

  // ===========================================================================================
  // Input on the table

  private bindInput() {
    const c = this.canvas;
    const local = (e: PointerEvent) => {
      const { x, y } = pointIn(c, e);
      return { px: x, py: y };
    };
    c.addEventListener('pointerdown', (e) => {
      unlockAudio();
      this.closeMenus();
      if (!this.canShoot()) return;
      const { px, py } = local(e);
      const w = this.renderer.toWorld(px, py);
      const m = this.match!;
      if (m.frame.ballInHand) {
        const p = this.cuePos();
        // Fingers need a bigger target than a mouse: at least 34 px around the ball.
        const at = this.renderer.toScreen(p.x, p.y);
        const near = Math.hypot(w.x - p.x, w.y - p.y) < this.table.R * 3.2 || Math.hypot(px - at.x, py - at.y) < (e.pointerType === 'mouse' ? 18 : 34);
        if (near) {
          this.drag = 'place';
          this.movePlace(w.x, w.y);
          c.setPointerCapture(e.pointerId);
          return;
        }
      }
      if (e.button !== 0) return;
      // The table only ever turns the cue; striking belongs to the power bar. A tap points at the
      // spot, a drag turns from anywhere, so the finger never covers the ball you are aiming at.
      this.drag = 'aim';
      this.dragStart = { x: px, y: py };
      this.touchMoved = false;
      this.touchAngle = this.angleTo(w);
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      if (!this.canShoot()) return;
      const { px, py } = local(e);
      const w = this.renderer.toWorld(px, py);
      if (this.drag === 'place') this.movePlace(w.x, w.y);
      else if (this.drag === 'aim') {
        if (!this.touchMoved && Math.hypot(px - this.dragStart.x, py - this.dragStart.y) < 8) return;
        const angle = this.angleTo(w);
        if (this.touchMoved) {
          let d = angle - this.touchAngle;
          if (d > Math.PI) d -= Math.PI * 2;
          else if (d < -Math.PI) d += Math.PI * 2;
          // Right next to the cue ball a tiny move is a huge angle: calm it down.
          const p = this.cuePos();
          this.rotateAim(d * Math.min(1, Math.hypot(w.x - p.x, w.y - p.y) / 300));
        }
        this.touchMoved = true;
        this.touchAngle = angle;
      }
    });
    const end = (e: PointerEvent) => {
      if (this.drag === 'aim' && !this.touchMoved && this.canShoot()) {
        const { px, py } = local(e);
        const w = this.renderer.toWorld(px, py);
        if (!this.pickStriker(px, py, w, e.pointerType === 'mouse' ? 4 : 14)) this.setAimTo(w.x, w.y);
      }
      this.drag = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', () => { this.drag = null; this.pull = 0; this.renderPower(); });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('wheel', (e) => {
      if (!this.canShoot()) return;
      e.preventDefault();
      this.rotateAim(Math.sign(e.deltaY) * (e.shiftKey ? 0.01 : 0.0025));
      this.spinWheelVisual(Math.sign(e.deltaY) * 6);
    }, { passive: false });
  }

  /** Pyramid: a tap on a ball makes it the one to strike. True if the tap was on a ball. */
  private pickStriker(px: number, py: number, w: { x: number; y: number }, slack: number): boolean {
    const m = this.match!;
    if (!m.frame.pyramid?.broken) return false;
    let best: Ball | null = null, bd = Infinity;
    for (const b of m.frame.balls) {
      if (!b.on) continue;
      const d = Math.hypot(b.x - w.x, b.y - w.y);
      if (d < bd) { bd = d; best = b; }
    }
    if (!best) return false;
    const at = this.renderer.toScreen(best.x, best.y);
    if (bd > this.table.R && Math.hypot(px - at.x, py - at.y) > slack) return false;
    if (best.id !== this.striker) {
      this.striker = best.id;
      this.aimAtBallOn();
      this.aimDirty = true;
    }
    return true;
  }
  private chooseHinted = false;

  private touchMoved = false;
  private touchAngle = 0;

  private angleTo(w: { x: number; y: number }): number {
    const p = this.cuePos();
    return Math.atan2(w.y - p.y, w.x - p.x);
  }

  private movePlace(x: number, y: number) {
    this.place = clampToZone(this.table, this.zone(), x, y);
    this.aimDirty = true;
  }

  private onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t?.closest('input, textarea, select, button, a, [contenteditable="true"], [role="dialog"], [role="alertdialog"]')) return;
    if (this.overlayKind || document.querySelector('[aria-modal="true"]')) return;
    if (e.key === 'Escape') { this.closeMenus(); if (this.drag) { this.drag = null; this.pull = 0; this.renderPower(); } return; }
    if (!this.canShoot()) return;
    const big = e.shiftKey ? 6 : 1;
    switch (e.key) {
      case 'ArrowLeft': this.rotateAim(-0.0025 * big); this.spinWheelVisual(-6); break;
      case 'ArrowRight': this.rotateAim(0.0025 * big); this.spinWheelVisual(6); break;
      case 'ArrowUp': this.pull = Math.min(1, this.pull + 0.05); this.aimDirty = true; this.renderPower(); break;
      case 'ArrowDown': this.pull = Math.max(0, this.pull - 0.05); this.aimDirty = true; this.renderPower(); break;
      case ' ':
      case 'Enter': this.shoot(); break;
      default: return;
    }
    e.preventDefault();
  };

  private onResize = () => {
    keepSideways(!this.inLobby);
    const w = this.root.clientWidth || window.innerWidth, hgt = this.root.clientHeight || window.innerHeight;
    const portrait = hgt > w * 1.05;
    const phone = !this.inLobby && !portrait && hgt <= 520;
    this.root.classList.toggle('compact', phone);
    const short = hgt < 520;
    let pad = portrait
      ? { top: 222, right: 76, bottom: 86, left: 76 }
      : { top: short ? 138 : 224, right: 110, bottom: 80, left: 100 };
    // In the lobby, slide the table out from under the panel when there is room.
    if (this.inLobby) pad = w > 900 ? { top: 100, right: 32, bottom: 40, left: Math.min(560, w * 0.42) } : { top: 80, right: 8, bottom: 16, left: 8 };
    if (phone) {
      // The table gets the whole screen except a thin strip on top and the two control rails.
      const css = getComputedStyle(this.root);
      const inset = (side: string) => parseFloat(css.getPropertyValue(`--safe-${side}`)) || 0;
      // The home indicator may float over the bottom rail; it does not need its own strip.
      pad = { top: 42 + inset('top'), right: 66 + inset('right'), bottom: 8 + inset('bottom') / 3, left: 62 + inset('left') };
    }
    this.renderer.setPadding(pad);
    this.placeRails();
  };

  // ===========================================================================================
  // HUD

  private buildHud() {
    this.sides = [h('div.side-card'), h('div.side-card.right')];
    this.midEl = h('div.mid');
    this.boardEl = h('div.board', { role: 'region', 'aria-label': tr('Рахунок', 'Счёт', 'Score') }, this.sides[0], this.midEl, this.sides[1]);
    this.statusEl = h('div.status', { 'aria-live': 'polite' });
    this.commentaryEl = h('div.commentary', { role: 'status' });

    this.menuEl = h('div.menu.panel', { hidden: true, role: 'menu' });
    const menuBtn = h('button.icon-btn.menu-btn', { type: 'button', 'aria-label': tr('Меню', 'Меню', 'Menu'), title: tr('Меню столу', 'Меню стола', 'Table menu'), onclick: () => this.toggleMenu() }, icon('sliders'));
    this.chatBtn = h('button.icon-btn', { type: 'button', 'aria-label': tr('Чат', 'Чат', 'Chat'), onclick: () => this.toggleChat() }, icon('chat')) as HTMLButtonElement;
    const reactBtn = h('button.icon-btn', { type: 'button', 'aria-label': tr('Надіслати реакцію', 'Отправить реакцию', 'Send a reaction'), onclick: () => { this.reactEl.hidden = !this.reactEl.hidden; this.menuEl.hidden = true; } }, icon('smile'));

    this.chatLog = h('div.chat-log');
    const input = h('input.input', { placeholder: tr('Напишіть щось', 'Напишите что-нибудь', 'Say something'), maxlength: 240, 'aria-label': tr('Повідомлення', 'Сообщение', 'Message') }) as HTMLInputElement;
    const form = h('form.row', {
      onsubmit: (e: Event) => {
        e.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        this.session.send({ t: 'chat', text });
        input.value = '';
      },
    }, input, h('button.btn.btn-sm', { type: 'submit' }, tr('Надіслати', 'Отправить', 'Send')));
    this.chatEl = h('div.drawer.panel', { hidden: true },
      h('div.card-head', {}, h('h2', {}, tr('Чат', 'Чат', 'Chat')), h('button.icon-btn', { type: 'button', 'aria-label': tr('Закрити чат', 'Закрыть чат', 'Close chat'), onclick: () => this.toggleChat() }, icon('x', 18))),
      this.chatLog, form);

    this.reactEl = h('div.react-bar', { hidden: true, style: 'right: 12px; top: 64px' });
    for (const e of REACTIONS) {
      this.reactEl.append(h('button', { type: 'button', 'aria-label': tr(`Реакція ${e}`, `Реакция ${e}`, `React ${e}`), onclick: () => { this.session.send({ t: 'react', emoji: e }); this.reactEl.hidden = true; } }, e));
    }

    this.scrimEl = h('div.scrim', { hidden: true });
    this.topbar = h('header.room-header', {},
      h('div.room-identity', {}, h('span.eight-mark', { 'aria-hidden': 'true' }, '8'),
        h('div', {}, h('span.room-brand', {}, 'obsidian'), h('span.room-kind', {}, tr('Ваш стіл', 'Ваш стол', 'Your table')))),
      h('div.room-actions', {}, menuBtn, reactBtn, this.chatBtn),
    );
    this.buildRails();
    const help = h('div.table-help', {}, h('span', {}, tr('Приціл', 'Цель', 'Aim')), h('span', { 'aria-hidden': 'true' }, '·'), h('span', {}, tr('Замах', 'Замах', 'Pull')), h('span', { 'aria-hidden': 'true' }, '·'), h('span', {}, tr('Удар', 'Удар', 'Shoot')), h('button', { type: 'button', onclick: () => maybeShowHowTo(true) }, icon('help', 15), tr('Керування', 'Управление', 'Controls')));
    this.root.append(this.topbar, h('div.scoreboard-wrap', {}, this.boardEl), this.statusEl, this.commentaryEl, this.powerRail, this.aimRail, this.menuEl, this.chatEl, this.reactEl, this.scrimEl, this.spinPad, help);
    this.hudEls = [this.boardEl, this.statusEl, this.commentaryEl, this.powerRail, this.aimRail, help];
  }

  /** Power bar on one edge; spin and the fine-aim wheel on the other. */
  private buildRails() {
    // ---- power
    this.powerEl = h('div.power', {
      role: 'slider', tabindex: 0,
      'aria-label': tr('Сила. Потягніть униз і відпустіть для удару.', 'Сила. Потяните вниз и отпустите для удара.', 'Power. Pull down and let go to shoot.'),
      'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': 0,
    }, h('div.heat'), h('div.ticks'), h('div.stick', {}, cueCanvas(20, 420)), h('div.pct.num'));
    const setPower = (e: PointerEvent) => {
      // Charged by how far you pull, not by where you touch: a tap never strikes.
      this.pull = Math.max(0, Math.min(1, (pointIn(this.powerEl, e).y - this.powerFrom - 6) / (this.powerEl.clientHeight * 0.72)));
      this.aimDirty = true;
      this.renderPower();
    };
    this.powerEl.addEventListener('pointerdown', (e) => {
      unlockAudio();
      if (!this.canShoot()) return;
      this.drag = 'power-bar';
      this.powerFrom = pointIn(this.powerEl, e).y;
      this.powerEl.setPointerCapture(e.pointerId);
      setPower(e);
    });
    this.powerEl.addEventListener('pointermove', (e) => { if (this.drag === 'power-bar') setPower(e); });
    this.powerEl.addEventListener('pointerup', () => {
      if (this.drag !== 'power-bar') return;
      this.drag = null;
      if (this.pull >= 0.03) this.shoot();
      else { this.pull = 0; this.renderPower(); }
    });
    this.powerEl.addEventListener('pointercancel', () => { this.drag = null; this.pull = 0; this.renderPower(); });
    this.powerRail = h('div.rail', {}, h('span.cap', { 'aria-hidden': 'true' }, tr('СИЛА', 'СИЛА', 'POWER')), this.powerEl);

    // ---- spin
    this.spinEl = h('div.spin', { role: 'slider', tabindex: 0, 'aria-label': tr('Гвинт: точка удару по битку. Клавіші W A S D.', 'Винт: точка удара по битку. Клавиши W A S D.', 'Spin: where the cue meets the ball. Keys W A S D.') }, h('div.tip'));
    const pad = h('div.spin', { 'aria-hidden': 'true' }, h('div.tip'));
    this.spinPad = h('div.spin-pad', { hidden: true }, pad, h('span', {}, tr('Ведіть точку удару. Торкніться поруч, щоб закрити.', 'Ведите точку удара. Коснитесь рядом, чтобы закрыть.', 'Drag the contact point. Tap outside to close.')));
    this.spinPad.addEventListener('pointerdown', (e) => { if (e.target !== pad) this.spinPad.hidden = true; });
    const setSpin = (e: PointerEvent) => {
      const ball = e.currentTarget as HTMLElement;
      const at = pointIn(ball, e);
      let x = (at.x / ball.offsetWidth) * 2 - 1;
      let y = -((at.y / ball.offsetHeight) * 2 - 1);
      const l = Math.hypot(x, y);
      if (l > 1) { x /= l; y /= l; }
      if (l < 0.14) { x = 0; y = 0; }
      this.spinX = x;
      this.spinY = y;
      this.aimDirty = true;
      this.renderSpin();
    };
    for (const el of [this.spinEl, pad]) {
      el.addEventListener('pointerdown', (e) => {
        if (!this.canShoot()) return;
        // On a phone the small ball opens a large one: a fingertip needs the room.
        if (el === this.spinEl && this.root.classList.contains('compact')) { this.spinPad.hidden = false; return; }
        el.setPointerCapture(e.pointerId);
        setSpin(e);
      });
      el.addEventListener('pointermove', (e) => { if (this.canShoot() && el.hasPointerCapture(e.pointerId)) setSpin(e); });
    }
    this.spinEl.addEventListener('dblclick', () => { if (!this.canShoot()) return; this.spinX = 0; this.spinY = 0; this.aimDirty = true; this.renderSpin(); });
    this.spinEl.addEventListener('keydown', (e) => {
      if (!this.canShoot()) return;
      const step = 0.1;
      if (e.key === 'w') this.spinY = Math.min(1, this.spinY + step);
      else if (e.key === 's') this.spinY = Math.max(-1, this.spinY - step);
      else if (e.key === 'a') this.spinX = Math.max(-1, this.spinX - step);
      else if (e.key === 'd') this.spinX = Math.min(1, this.spinX + step);
      else return;
      e.preventDefault();
      this.aimDirty = true;
      this.renderSpin();
    });

    // ---- fine-aim wheel: drag up and down to turn the cue a hair at a time
    this.wheelEl = h('div.wheel', { role: 'slider', tabindex: 0, 'aria-label': tr('Точне наведення. Крутіть угору й униз або тисніть стрілки.', 'Точная наводка. Крутите вверх и вниз или жмите стрелки.', 'Fine aim. Turn it up and down or use the arrow keys.') }, h('div.ridges'));
    let lastY = 0;
    this.wheelEl.addEventListener('pointerdown', (e) => {
      if (!this.canShoot()) return;
      lastY = pointIn(this.wheelEl, e).y;
      this.wheelEl.setPointerCapture(e.pointerId);
    });
    this.wheelEl.addEventListener('pointermove', (e) => {
      if (!this.wheelEl.hasPointerCapture(e.pointerId) || !this.canShoot()) return;
      const { y } = pointIn(this.wheelEl, e);
      const dy = y - lastY;
      lastY = y;
      this.rotateAim(dy * 0.0006);
      this.spinWheelVisual(dy);
    });

    this.trayEl = h('div.tray', { 'aria-label': tr('Забиті кулі', 'Забитые шары', 'Potted balls') });
    this.aimRail = h('div.rail', {}, h('span.cap', { 'aria-hidden': 'true' }, tr('ГВИНТ', 'ВИНТ', 'SPIN')), this.spinEl, h('div.rail-low', {}, this.wheelEl, this.trayEl));
    this.renderSpin();
    this.renderPower();
  }

  private powerFrom = 0;

  private placeRails() {
    const lefty = prefs().leftHanded;
    this.powerRail.className = `rail ${lefty ? 'right' : 'left'}`;
    this.aimRail.className = `rail ${lefty ? 'left' : 'right'}`;
  }

  private spinWheelVisual(dy: number) {
    this.wheelOffset = (this.wheelOffset + dy) % 12;
    (this.wheelEl.firstChild as HTMLElement).style.transform = `translateY(${this.wheelOffset}px)`;
  }

  private renderSpin() {
    const length = Math.hypot(this.spinX, this.spinY);
    if (length > 1) { this.spinX /= length; this.spinY /= length; }
    if (!this.spinEl) return;
    for (const tip of [this.spinEl, this.spinPad].map((el) => el.querySelector('.tip') as HTMLElement)) {
      tip.style.left = `${50 + this.spinX * 38}%`;
      tip.style.top = `${50 - this.spinY * 38}%`;
    }
    this.spinEl.setAttribute('aria-valuetext', spinWords(this.spinX, this.spinY));
  }

  private renderPower() {
    if (!this.powerEl) return;
    const p = this.pull;
    const heat = this.powerEl.querySelector('.heat') as HTMLElement;
    const stick = this.powerEl.querySelector('.stick') as HTMLElement;
    const pct = this.powerEl.querySelector('.pct') as HTMLElement;
    heat.style.setProperty('--charge', String(p));
    stick.style.transform = `translateY(${p * this.powerEl.clientHeight * 0.72}px)`;
    pct.textContent = p > 0 ? `${Math.round(p * 100)}` : '';
    this.powerEl.setAttribute('aria-valuenow', String(Math.round(p * 100)));
    const can = this.canShoot();
    if (!can) this.spinPad.hidden = true;
    this.powerEl.classList.toggle('disabled', !can);
    this.wheelEl?.classList.toggle('disabled', !can);
  }

  private updateHud() {
    const room = this.session.room;
    const m = this.match;
    if (!room) return;
    const practice = (m?.settings ?? room.settings).mode === 'practice';

    for (const seat of [0, 1] as Seat[]) {
      const card = this.sides[seat];
      card.innerHTML = '';
      if (practice && seat === 1) {
        card.classList.remove('active');
        card.append(
          h('div.faces', {}, h('span.avatar', {}, icon('target', 18))),
          h('div.who', {}, h('div.name', {}, m?.settings.game !== 'snooker' ? tr('Найкраща серія', 'Лучшая серия', 'Best run') : tr('Найкращий брейк', 'Лучший брейк', 'Highest break')), h('div.sub', {}, tr(`Забито: ${m?.stats[0].pots ?? 0}`, `Забито: ${m?.stats[0].pots ?? 0}`, `Potted: ${m?.stats[0].pots ?? 0}`))),
          h('span.score', {}, String(m?.stats[0].highBreak ?? 0)),
        );
        continue;
      }
      const active = !!m && m.frame.turn === seat && !m.frame.over;
      const upChair = m && isDoubles(m.settings) ? seat + 2 * (m.up?.[seat] ?? 0) : seat;
      const mem = this.memberAt(upChair);
      const doubles = this.chairsOf(seat).length > 1;
      card.classList.toggle('active', active);
      card.classList.toggle('away', !!mem && !mem.connected);
      let sub = '';
      const snooker = m?.settings.game === 'snooker', pool = !snooker;
      const group = m?.frame.pool?.groups[seat] ?? null;
      if (m) {
        if (m.frame.pool) sub = group ? `${group === 'solid' ? tr('Суцільні', 'Сплошные', 'Solids') : tr('Смугасті', 'Полосатые', 'Stripes')}` : m.frame.pool?.broken ? tr('Відкритий стіл', 'Открытый стол', 'Open table') : '';
        if (active && m.frame.currentBreak > 0) sub = pool ? tr(`${sub ? sub + ', ' : ''}серія ${m.frame.currentBreak}`, `${sub ? sub + ', ' : ''}серия ${m.frame.currentBreak}`, `${sub ? sub + ', ' : ''}run ${m.frame.currentBreak}`) : tr(`Серія ${m.frame.currentBreak}`, `Серия ${m.frame.currentBreak}`, `Break ${m.frame.currentBreak}`);
        else if (doubles) sub = active ? tr(`Б’є ${this.playerName(upChair)}`, `Бьёт ${this.playerName(upChair)}`, `${this.playerName(upChair)} to shoot`) : tr(`Далі ${this.playerName(upChair)}`, `Далее ${this.playerName(upChair)}`, `Next: ${this.playerName(upChair)}`);
        else if (active && mem?.id === BOT_ID && !this.anim) sub = tr('Думає…', 'Думает…', 'Thinking…');
        else if (!pool && m.stats[seat].highBreak > 0) sub = tr(`Найкраща серія ${m.stats[seat].highBreak}`, `Лучшая серия ${m.stats[seat].highBreak}`, `Best break ${m.stats[seat].highBreak}`);
        if (mem && !mem.connected) sub = tr(`${mem.name}: немає зв’язку`, `${mem.name}: нет связи`, `${mem.name}: offline`);
      }
      const faces = h('div.faces', {}, ...this.chairsOf(seat).map((c) => h('span.avatar', { class: doubles && c !== upChair ? 'dim' : '' }, this.memberAt(c)?.avatar ?? '·')));
      // Pool: the group's balls still on the table, as little balls.
      const groupRack = group && m ? h('div.mini-rack', { 'aria-label': tr('Залишилося забити', 'Осталось забить', 'Left to pot') },
        ...m.frame.balls.filter((b) => b.on && groupOf(b.n) === group).map((b) => miniBall(b.n!)))
        : m?.frame.pyramid ? h('div.mini-rack', { 'aria-label': tr('Забиті кулі', 'Забитые шары', 'Potted balls') }, ...m.frame.pyramid.shelf[seat].map((id) => miniBall(m.frame.balls[id].n ?? 0, true))) : null;
      card.append(
        faces,
        h('div.who', {}, h('div.name', {}, this.nameOf(seat)), h('div.sub', {}, sub), groupRack),
        h('span.score', { 'aria-label': `${this.nameOf(seat)}: ${m?.frame.scores[seat] ?? 0}${pool ? tr(' забито', ' забито', ' potted') : tr(' очок', ' очков', ' points')}` }, String(m?.frame.scores[seat] ?? 0)),
      );
    }
    this.midEl.innerHTML = '';
    if (m && !practice) {
      this.midEl.append(h('div.fs', {}, `${m.frames[0]} – ${m.frames[1]}`), h('div.bo', {}, m.settings.bestOf > 1 ? raceTo(m.settings.bestOf) : tr(`Партія ${m.frameNo}`, `Партия ${m.frameNo}`, `Frame ${m.frameNo}`)));
    } else {
      this.midEl.append(h('div.fs', {}, practice ? `${m?.frameNo ?? 1}` : '0 – 0'), h('div.bo', {}, practice ? tr('Розклад', 'Расклад', 'Rack') : tr('Партії', 'Партии', 'Frames')));
    }

    // A local game has no lobby, so there the wheel follows this player's own switch in the menu.
    this.wheelEl.hidden = !(room.kind === 'local' ? prefs().lastSettings : m?.settings ?? room.settings).fineAim;
    const down = m?.settings.game === 'snooker' ? [] : m?.frame.balls.filter((b) => !b.on && (m.frame.pyramid || b.kind === 'pool')) ?? [];
    this.trayEl.hidden = !m || m.settings.game === 'snooker';
    this.trayEl.replaceChildren(...down.map((b) => { const el = miniBall(b.n ?? 0, !!m?.frame.pyramid); if (b.n) el.append(h('i', {}, String(b.n))); return el; }));

    // Status tags under the board.
    this.statusEl.innerHTML = '';
    if (!m || m.frame.over) { this.renderPower(); return; }
    const f = m.frame;
    const placing = f.ballInHand && this.controls(f.turn);
    const where = f.hand === 'table' ? tr('будь-куди', 'куда угодно', 'anywhere') : f.hand === 'kitchen' ? tr('за лінію', 'за линию', 'behind the line') : tr('у сектор D', 'в сектор D', 'in the D');
    if (placing) this.statusEl.append(h('span.tag.go.placing', {}, h('span.long', {}, practice ? '' : tr('Ваш удар: ', 'Ваш удар: ', 'Your shot: ')), tr(`биток ${where}`, `биток ${where}`, `cue ball ${where}`)));
    else if (this.canShoot() && !practice) this.statusEl.append(h('span.tag.go', {}, tr('Ваш удар', 'Ваш удар', 'Your shot')));
    const pool = m.settings.game !== 'snooker';
    const dot = h('span.ball-dot');
    if (f.pyramid) dot.style.background = '#f3ead6';
    else if (pool) {
      const g = f.pool?.groups[f.turn];
      const left = g ? f.balls.some((b) => b.on && groupOf(b.n) === g) : true;
      dot.style.background = !g ? 'conic-gradient(#f2c014 0 50%, #f6f1e6 0)' : !left ? '#121212' : g === 'solid' ? '#d42a2a' : 'linear-gradient(#f6f1e6 30%, #1d4fc0 30% 70%, #f6f1e6 70%)';
    } else {
      dot.style.background = f.freeBall ? '#ffffff' : f.phase === 'reds' ? BALL_COLORS.red.base : f.phase === 'color'
        ? 'conic-gradient(#e9c21b 0 16%, #0f7a3c 0 33%, #6b3a1c 0 50%, #1347b5 0 66%, #ee7fa6 0 83%, #17161a 0)'
        : BALL_COLORS[sequenceTarget(f.balls) ?? 'black'].base;
    }
    this.statusEl.append(h('span.tag.on', {}, dot, onLabel(m)));
    if (!practice && !pool) {
      const rem = pointsRemaining(f);
      this.statusEl.append(h('span.tag', {}, tr(`На столі ${read(points(rem))}`, `На столе ${read(points(rem))}`, `${read(points(rem))} on the table`)));
      const lead = f.scores[f.turn] - f.scores[1 - f.turn];
      if (-lead > rem) this.statusEl.append(h('span.tag.hot', {}, tr('Потрібні снукери', 'Нужны снукеры', 'Snookers needed')));
    }
    if (f.respottedBlack) this.statusEl.append(h('span.tag.warn', {}, tr('Вирішує чорна', 'Решает чёрный', 'Black decides')));
    if (f.decision && !this.controls(f.decision.seat)) this.statusEl.append(h('span.tag.warn', {}, tr(`Обирає ${this.nameOf(f.decision.seat)}`, `Выбирает ${this.nameOf(f.decision.seat)}`, `${this.nameOf(f.decision.seat)} to choose`)));
    if (this.replay) this.statusEl.append(h('span.tag.warn', {}, icon('replay', 14), tr('Повтор', 'Повтор', 'Replay')));
    this.statusEl.append(h('span.tag', { 'data-clock': '1', hidden: true }));
    this.renderPower();
  }

  private updateClock(now: number) {
    const el = this.statusEl.querySelector('[data-clock]') as HTMLElement | null;
    if (!el) return;
    if (this.clockDeadline === null || this.anim || this.match?.frame.over) { el.hidden = true; return; }
    const left = Math.max(0, Math.ceil((this.clockDeadline - now) / 1000));
    const text = tr(`Залишилося ${left} с`, `Осталось ${left} с`, `${left} s left`);
    if (el.textContent !== text) {
      el.textContent = text;
      el.className = left <= 5 ? 'tag hot' : 'tag';
    }
    el.hidden = false;
  }

  private say(text: string, foul: boolean) {
    this.commentaryEl.textContent = text;
    this.commentaryEl.classList.toggle('foul', foul);
    if (this.commentaryTimer) clearTimeout(this.commentaryTimer);
    this.commentaryTimer = setTimeout(() => { this.commentaryEl.textContent = ''; }, 5200);
  }

  // ===========================================================================================
  // Overlays

  private openOverlay(kind: string, card: HTMLElement) {
    this.overlayCleanup?.();
    this.overlayKind = kind;
    this.scrimEl.innerHTML = '';
    this.scrimEl.append(card);
    this.scrimEl.hidden = false;
    this.overlayCleanup = mountDialog(this.scrimEl, () => { if (this.overlayKind === 'confirm') this.closeOverlay(); });
  }

  private closeOverlay() {
    this.overlayCleanup?.();
    this.overlayCleanup = null;
    this.overlayKind = '';
    this.scrimEl.hidden = true;
    this.scrimEl.innerHTML = '';
  }

  private card(ic: IconName | null, title: string, ...body: Array<HTMLElement | string | null>) {
    return h('div.card.panel', { role: 'dialog', 'aria-label': title },
      ic ? h('div.eyebrow-icon', { class: ic === 'flag' ? 'red' : '' }, icon(ic, 24)) : null,
      h('h2', {}, title),
      ...body,
    );
  }

  private showDecision() {
    const m = this.match!;
    const d = m.frame.decision!;
    const foul = m.lastShot?.foul;
    const offender = this.nameOf(d.offender);
    const local = this.session.room?.kind === 'local';
    const who = local ? this.nameOf(d.seat) : tr('Вам', 'Вам', 'You');
    this.openOverlay('decision', this.card('flag', foul ? tr(`Фол: ${offender}`, `Фол: ${offender}`, `Foul: ${offender}`) : tr('Ваш вибір', 'Ваш выбор', 'Your choice'),
      h('p', {}, foul ? `${cap(read(foul.reason))}. ${who}: +${read(points(foul.penalty))}.` : ''),
      d.freeBall ? h('p', {}, tr('Прямий удар закрито, тому куля вільна: грати можна будь-яку.', 'Прямой удар закрыт, поэтому шар свободный: играть можно любой.', 'You are snookered, so it is a free ball: play any ball.')) : null,
      h('div.actions', {},
        h('button.btn.btn-gold', { type: 'button', onclick: () => { this.session.send({ t: 'decide', seq: m.seq, choice: 'play' }); this.closeOverlay(); } }, d.freeBall ? tr('Грати вільну кулю', 'Играть свободный шар', 'Play the free ball') : tr('Грати звідси', 'Играть отсюда', 'Play from here')),
        m.settings.playAgain ? h('button.btn', { type: 'button', onclick: () => { this.session.send({ t: 'decide', seq: m.seq, choice: 'putBack' }); this.closeOverlay(); } }, tr(`Нехай б’є ${offender}`, `Пусть бьёт ${offender}`, `Put ${offender} back in`)) : null,
      ),
    ));
  }

  private showEndCard() {
    const m = this.match;
    if (!m) return;
    const practice = m.settings.mode === 'practice';
    const seated = this.myChairs().length > 0 || this.session.isHost;
    const f = m.frame;
    if (practice) {
      this.openOverlay('frame', this.card('trophy', tr('Стіл очищено', 'Стол очищен', 'Table cleared'),
        h('p', {}, tr(`Найкраща серія: ${m.stats[0].highBreak}. Забито ${m.stats[0].pots}, ударів ${m.stats[0].shots}.`, `Лучшая серия: ${m.stats[0].highBreak}. Забито ${m.stats[0].pots}, ударов ${m.stats[0].shots}.`, `Best run: ${m.stats[0].highBreak}. Potted: ${m.stats[0].pots}, shots: ${m.stats[0].shots}.`)),
        h('div.actions', {}, h('button.btn.btn-gold', { type: 'button', onclick: () => this.session.send({ t: 'nextFrame', seq: m.seq }) }, tr('Розставити знову', 'Расставить заново', 'Rack again'))),
      ));
      return;
    }
    const w = f.winner ?? 0;
    const statRows: Array<[string, (s: Seat) => string]> = [
      [tr('Рахунок партії', 'Счёт партии', 'Frame score'), (s) => String(f.scores[s])],
      [tr('Найкраща серія', 'Лучшая серия', 'Best run'), (s) => String(m.stats[s].highBreak)],
      [tr('Забито куль', 'Забито шаров', 'Balls potted'), (s) => String(m.stats[s].pots)],
      [tr('Фоли', 'Фолы', 'Fouls'), (s) => String(m.stats[s].fouls)],
    ];
    const table = h('table.stats', {},
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, this.nameOf(0)), h('th', {}, this.nameOf(1)))),
      h('tbody', {}, ...statRows.map(([label, fn]) => h('tr', {}, h('td', {}, label), h('td.big', {}, fn(0)), h('td.big', {}, fn(1))))),
    );
    if (!m.over) {
      this.openOverlay('frame', this.card('trophy', tr(`Партія ${m.frameNo}: перемога, ${this.nameOf(w)}`, `Партия ${m.frameNo}: победа, ${this.nameOf(w)}`, `Frame ${m.frameNo} won: ${this.nameOf(w)}`),
        h('p', {}, tr(`За партіями ${m.frames[0]}–${m.frames[1]}. ${raceTo(m.settings.bestOf)}.`, `По партиям ${m.frames[0]}–${m.frames[1]}. ${raceTo(m.settings.bestOf)}.`, `Frames ${m.frames[0]}–${m.frames[1]}. ${raceTo(m.settings.bestOf)}.`)),
        table,
        h('div.actions', {}, seated
          ? h('button.btn.btn-gold', { type: 'button', onclick: () => this.session.send({ t: 'nextFrame', seq: m.seq }) }, tr('Наступна партія', 'Следующая партия', 'Next frame'))
          : h('p', {}, tr('Чекаємо, коли гравці почнуть наступну партію.', 'Ждём, когда игроки начнут следующую партию.', 'Waiting for the players to start the next frame.'))),
      ));
      return;
    }
    this.showMatchEnd(table);
  }

  private showMatchEnd(table: HTMLElement) {
    const m = this.match!;
    const room = this.session.room!;
    const w = m.winner ?? 0;
    const local = room.kind === 'local';
    const voted = room.rematchVotes.includes(this.session.you);
    const waitingOn = room.seats.filter((s) => s && !room.rematchVotes.includes(s)).map((s) => room.members.find((x) => x.id === s)?.name).filter(Boolean);
    const seated = this.myChairs().length > 0;
    const sideMember = (side: Seat): Member => ({ ...(this.memberAt(side) ?? { id: '', cue: 'maple', connected: true, avatar: '🎱', name: '' }), name: this.nameOf(side) });
    const players: [Member | undefined, Member | undefined] = [sideMember(0), sideMember(1)];
    this.openOverlay('match', this.card('trophy', tr(`Перемога: ${this.nameOf(w)}, ${m.frames[w]}–${m.frames[1 - w]}`, `Победа: ${this.nameOf(w)}, ${m.frames[w]}–${m.frames[1 - w]}`, `Winner: ${this.nameOf(w)}, ${m.frames[w]}–${m.frames[1 - w]}`),
      table,
      h('div.actions', {},
        seated ? h('button.btn.btn-gold', { type: 'button', disabled: voted && !local, onclick: () => this.session.send({ t: 'rematch' }) }, voted && !local ? tr(`Чекаємо: ${waitingOn.join(', ') || 'суперник'}`, `Ждём: ${waitingOn.join(', ') || 'соперник'}`, `Waiting for ${waitingOn.join(', ') || 'opponent'}`) : tr('Реванш', 'Реванш', 'Rematch')) : null,
        h('button.btn', { type: 'button', onclick: () => shareResult(m, players) }, icon('share', 18), tr('Поділитися', 'Поделиться', 'Share')),
      ),
      h('div.actions', {},
        this.session.isHost && !local ? h('button.btn.btn-ghost', { type: 'button', onclick: () => this.session.send({ t: 'toLobby' }) }, tr('Змінити налаштування', 'Изменить настройки', 'Change settings')) : null,
        h('button.btn.btn-ghost', { type: 'button', onclick: () => this.hooks.leave() }, tr('Вийти з-за столу', 'Выйти из-за стола', 'Leave the table')),
      ),
    ));
  }

  private confirmCard(title: string, body: string, ok: string, run: () => void) {
    this.openOverlay('confirm', h('div.card.panel', { role: 'alertdialog', 'aria-label': title },
      h('h2', {}, title),
      h('p', {}, body),
      h('div.actions', {},
        h('button.btn.btn-gold', { type: 'button', onclick: () => { this.closeOverlay(); run(); } }, ok),
        h('button.btn', { type: 'button', onclick: () => this.closeOverlay() }, tr('Грати далі', 'Играть дальше', 'Keep playing')),
      ),
    ));
  }

  /** A locked phone or a switched app: the session is already knocking, so only say so. */
  private reconnecting() {
    this.drag = null;
    this.pull = 0;
    this.awaitingEcho = 0;
    this.openOverlay('lost', this.card('link', tr('Відновлюємо зв’язок…', 'Восстанавливаем связь…', 'Reconnecting…'),
      h('p', { role: 'status' }, tr('Ваше місце збережено. Якщо господар столу згорнув гру, вона продовжиться, щойно він повернеться.', 'Ваше место сохранено. Если хозяин стола свернул игру, она продолжится, как только он вернётся.', 'Your seat is kept. If the host has switched away, the game goes on as soon as they are back.')),
      h('div.actions', {}, h('button.btn', { type: 'button', onclick: () => this.hooks.leave() }, tr('На головну', 'На главную', 'Main menu')))));
  }

  private lost() {
    const guest = !this.session.over && !this.session.isHost && this.session.room?.kind === 'online';
    this.openOverlay('lost', this.card('link', guest ? tr('Зв’язок втрачено', 'Связь потеряна', 'Connection lost') : tr('Стіл закрито', 'Стол закрыт', 'Table closed'),
      h('p', {}, guest ? tr('З’єднання з господарем столу перервалося. Якщо стіл ще відкритий, поверніться й продовжте з того самого місця.', 'Соединение с хозяином стола прервалось. Если стол ещё открыт, вернитесь и продолжите с того же места.', 'The connection to the host dropped. If the table is still open, rejoin and carry on where you left off.') : tr('Господар столу завершив гру.', 'Хозяин стола завершил игру.', 'The host has ended the game.')),
      h('div.actions', {},
        guest && this.hooks.reconnect ? h('button.btn.btn-gold', { type: 'button', onclick: () => this.hooks.reconnect!() }, tr('Повернутися', 'Вернуться', 'Rejoin')) : null,
        h('button.btn', { type: 'button', onclick: () => this.hooks.leave() }, tr('На головну', 'На главную', 'Main menu')),
      ),
    ));
  }

  // ===========================================================================================
  // Menu, chat, reactions

  private closeMenus() {
    this.menuEl.hidden = true;
    this.reactEl.hidden = true;
  }

  private toggleMenu() {
    if (!this.menuEl.hidden) { this.menuEl.hidden = true; return; }
    const p = prefs();
    const m = this.match;
    const room = this.session.room;
    const playing = room?.status === 'playing' && m && !m.frame.over && !m.over;
    const item = (ic: IconName, label: string, run: () => void, val = '', danger = false) =>
      h('button.item', { type: 'button', role: 'menuitem', class: danger ? 'danger' : '', onclick: () => { this.menuEl.hidden = true; run(); } }, icon(ic, 18), h('span', {}, label), val ? h('span.val', {}, val) : null);
    this.menuEl.innerHTML = '';
    this.menuEl.append(
      this.lastShot ? item('replay', tr('Повтор удару', 'Повтор удара', 'Replay the shot'), () => this.startReplay(), tr('повільно', 'замедленно', 'slow motion')) : '',
      item('help', tr('Як грати', 'Как играть', 'How to play'), () => maybeShowHowTo(true)),
      item('user', tr('Профіль і налаштування', 'Профиль и настройки', 'Profile and settings'), () => openProfile({ onChange: () => { this.placeRails(); this.updateHud(); } })),
      item(p.sound > 0 ? 'volume' : 'mute', tr('Звук', 'Звук', 'Sound'), () => {
        const v = p.sound > 0 ? 0 : 0.8;
        savePrefs({ sound: v });
        setVolume(v);
      }, p.sound > 0 ? tr('Увімк.', 'Вкл', 'On') : tr('Вимк.', 'Выкл', 'Off')),
      item('swap', tr('Для лівшів', 'Для левшей', 'Left-handed'), () => { savePrefs({ leftHanded: !p.leftHanded }); this.placeRails(); }, p.leftHanded ? tr('Увімк.', 'Вкл', 'On') : tr('Вимк.', 'Выкл', 'Off')),
      room?.kind === 'local' ? item('target', tr('Точне наведення', 'Точная наводка', 'Fine aim'), () => {
        savePrefs({ lastSettings: { ...p.lastSettings, fineAim: !p.lastSettings.fineAim } });
        this.updateHud();
      }, p.lastSettings.fineAim ? tr('Увімк.', 'Вкл', 'On') : tr('Вимк.', 'Выкл', 'Off')) : '',
      item('hash', tr('Цифри на кулях', 'Цифры на шарах', 'Numbers on balls'), () => savePrefs({ ballLabels: !p.ballLabels }), p.ballLabels ? tr('Увімк.', 'Вкл', 'On') : tr('Вимк.', 'Выкл', 'Off')),
      document.fullscreenEnabled ? item('phone', tr('На весь екран', 'На весь экран', 'Full screen'), () => {
        const lock = () => (screen.orientation as unknown as { lock?: (o: string) => Promise<void> })?.lock?.('landscape');
        void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().then(lock)).catch(() => {});
      }, document.fullscreenElement ? tr('Увімк.', 'Вкл', 'On') : tr('Вимк.', 'Выкл', 'Off')) : '',
      h('div.sep'),
      playing && this.myChairs().length ? item('flag', tr('Здати партію', 'Сдать партию', 'Concede frame'), () => {
        const seat = this.session.room?.kind === 'local' ? m!.frame.turn : this.session.mySides()[0];
        this.confirmCard(tr('Здати цю партію?', 'Сдать эту партию?', 'Concede this frame?'), tr(`Перемога дістанеться супернику: ${this.nameOf((1 - seat) as Seat)}.`, `Победа достанется сопернику: ${this.nameOf((1 - seat) as Seat)}.`, `The frame goes to ${this.nameOf((1 - seat) as Seat)}.`), tr('Здати', 'Сдать', 'Concede'), () => this.session.send({ t: 'concede', seq: m!.seq, seat }));
      }) : '',
      this.session.isHost && room?.kind === 'online' && room.status === 'playing'
        ? item('sliders', tr('До налаштувань столу', 'К настройкам стола', 'Table settings'), () => this.confirmCard(tr('Закінчити матч?', 'Закончить матч?', 'End the match?'), tr('Усі повернуться до налаштувань столу, де можна змінити правила.', 'Все вернутся к настройкам стола, где можно изменить правила.', 'Everyone goes back to the table settings, where you can change the rules.'), tr('Закінчити', 'Закончить', 'End match'), () => this.session.send({ t: 'toLobby' })))
        : '',
      item('logout', tr('Вийти з-за столу', 'Выйти из-за стола', 'Leave the table'), () => this.confirmCard(tr('Вийти з-за столу?', 'Выйти из-за стола?', 'Leave the table?'), this.session.isHost && room?.kind === 'online' ? tr('Ви господар, тому стіл закриється для всіх.', 'Вы хозяин, поэтому стол закроется для всех.', 'You are the host, so the table will close for everyone.') : tr('Повернутися можна за тим самим посиланням.', 'Вернуться можно по той же ссылке.', 'You can come back with the same link.'), tr('Вийти', 'Выйти', 'Leave'), () => this.hooks.leave()), '', true),
      h('div.credit', {}, tr('Автор: ', 'Автор: ', 'Author: '), h('a', { href: 'https://github.com/AtharvaLakhe', target: '_blank', rel: 'noopener' }, 'Atharva Lakhe'), ' · ', h('a', { href: REPO_URL, target: '_blank', rel: 'noopener' }, 'GitHub')),
    );
    this.menuEl.hidden = false;
    this.chatEl.hidden = true;
    this.reactEl.hidden = true;
  }

  private startReplay() {
    if (!this.lastShot || this.anim) return;
    this.replayOrients = new Orientations();
    this.replay = new ShotAnimator(this.table, this.lastShot.start, this.lastShot.params, this.replayOrients, {
      speed: 0.5,
      onImpact: (i) => this.renderer.impact(i.kind, i.x, i.y, i.speed),
    });
    this.animDelayUntil = performance.now() + 200;
    this.replayEndAt = 0;
    this.updateHud();
  }

  private toggleChat() {
    this.chatEl.hidden = !this.chatEl.hidden;
    this.menuEl.hidden = true;
    this.reactEl.hidden = true;
    if (!this.chatEl.hidden) {
      this.unread = 0;
      this.updateChatBadge();
      (this.chatEl.querySelector('input') as HTMLInputElement)?.focus();
      this.chatLog.scrollTop = this.chatLog.scrollHeight;
    }
  }

  private updateChatBadge() {
    this.chatBtn.querySelector('.badge')?.remove();
    if (this.unread > 0) this.chatBtn.append(h('span.badge', {}, String(Math.min(9, this.unread))));
  }

  private addChat(name: string, text: string) {
    this.chatLog.append(name ? h('div.m', {}, h('b', {}, name), text) : h('div.sys', {}, text));
    while (this.chatLog.children.length > 80) this.chatLog.firstChild?.remove();
    this.chatLog.scrollTop = this.chatLog.scrollHeight;
  }

  private floatReaction(from: string, name: string, emoji: string) {
    const room = this.session.room;
    const chair = room?.seats.indexOf(from) ?? -1;
    const card = chair >= 0 ? this.sides[chair % 2] : null;
    let x = this.root.clientWidth / 2, y = this.root.clientHeight * 0.4;
    if (card && !this.boardEl.hidden) {
      const r = card.getBoundingClientRect();
      const mid = pointIn(this.root, { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
      x = mid.x;
      y = mid.y + card.offsetHeight / 2 + 40;
    }
    const el = h('div.float-emoji', { style: `left:${x - 20 + (Math.random() * 40 - 20)}px; top:${y}px` }, emoji, h('small', {}, name));
    this.root.append(el);
    sfx.pop();
    setTimeout(() => el.remove(), 2300);
  }
}

/** Stroke timeline in ms: a short wind-up, an accelerating push, contact, then follow-through. */
function strokeTimes(power: number) {
  const wind = 110;
  const push = 170 - 90 * power;
  const contact = wind + push;
  const follow = 160;
  const hold = 420;
  const fade = 260;
  return { wind, push, contact, follow, end: contact + follow + hold + fade, fadeAt: contact + follow + hold, fade };
}

/** Where the cue tip is (mm behind the ball, negative once through it) at time t into the stroke. */
function strokeAt(pull: number, power: number, t: number): { offset: number; alpha: number; hit: boolean } | null {
  const T = strokeTimes(power);
  if (t > T.end) return null;
  const start = 8 + pull * MAX_PULL_MM;
  const wound = start + 18 + 30 * power;
  const through = -(30 + 170 * power);
  if (t < T.wind) {
    const k = t / T.wind;
    return { offset: start + (wound - start) * (1 - (1 - k) * (1 - k)), alpha: 1, hit: false };
  }
  if (t < T.contact) {
    const k = (t - T.wind) / T.push;
    return { offset: wound * (1 - k * k * k), alpha: 1, hit: false };
  }
  const k = Math.min(1, (t - T.contact) / T.follow);
  const alpha = t > T.fadeAt ? Math.max(0, 1 - (t - T.fadeAt) / T.fade) : 1;
  return { offset: through * (1 - (1 - k) * (1 - k)), alpha, hit: true };
}

/** `ivory`: a pyramid ball, where 0 is the coloured cue ball. */
function miniBall(n: number, ivory = false): HTMLElement {
  const c = ivory ? (n ? '#f3ead6' : '#8f1d2c') : poolColor(n);
  const el = h('span.mini-ball', { title: n ? String(n) : null });
  if (ivory) { el.style.background = c; return el; }
  el.style.background = n > 8 ? `linear-gradient(#f6f1e6 28%, ${c} 28% 72%, #f6f1e6 72%)` : c;
  return el;
}


function spinWords(x: number, y: number): string {
  if (Math.abs(x) < 0.05 && Math.abs(y) < 0.05) return tr('По центру', 'По центру', 'Centre');
  const v = y > 0.15 ? tr('накат', 'накат', 'topspin') : y < -0.15 ? tr('відтяжка', 'оттяжка', 'backspin') : '';
  const s = x > 0.15 ? tr('правий гвинт', 'правый винт', 'right spin') : x < -0.15 ? tr('лівий гвинт', 'левый винт', 'left spin') : '';
  return [v, s].filter(Boolean).join(tr(' і ', ' и ', ' and ')) || tr('По центру', 'По центру', 'Centre');
}
