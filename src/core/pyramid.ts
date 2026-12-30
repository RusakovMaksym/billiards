// Free pyramid ("Американка"): sixteen balls, and any of them may strike any other. Every ball that
// drops on a fair shot goes on the shooter's shelf; the first to eight wins the frame.
//
// The house version: the only fouls are touching nothing and running out of time. The balls potted
// on a foul come back, and so does one ball from the offender's shelf. A break that misses the rack
// is played again by the other side.

import type { Ball, ShotRecord } from './physics';
import { cloneMatch, endVisit, type MatchState, type Seat, type ShotSummary } from './rules';
import type { TableGeometry } from './table';
import { finish, returnCue, spot } from './pool8';
import { balls as ballCount, glue, say, tr, type Text } from './i18n';

export const PYRAMID_WIN = 8;

export interface PyramidState {
  /** False until the rack has been hit; until then only the cue ball may strike. */
  broken: boolean;
  /** Ids of the balls each side has potted, oldest first. */
  shelf: [number[], number[]];
}

export const newPyramid = (): PyramidState => ({ broken: false, shelf: [[], []] });

export const pyramidOnLabel = (f: { pyramid?: PyramidState }): string =>
  f.pyramid?.broken ? tr('Будь-яка куля', 'Любой шар', 'Any ball') : tr('Розбій', 'Разбой', 'Break');

export function resolvePyramid(prev: MatchState, record: ShotRecord, finalBalls: Ball[], table: TableGeometry): MatchState {
  const m = cloneMatch(prev);
  const f = m.frame;
  const shooter = f.turn;
  f.balls = finalBalls.map((b) => ({ ...b, vx: 0, vy: 0, sx: 0, sy: 0, side: 0 }));
  const st = f.pyramid ??= newPyramid();
  const stats = m.stats[shooter];
  stats.shots++;
  const summary: ShotSummary = { seat: shooter, points: 0, potted: record.potted.map((id) => f.balls[id].kind), foul: null, text: null, freeBallUsed: false };

  if (record.firstHit === null) {
    for (const id of record.potted) spot(table, f.balls, f.balls[id]);
    return penalise(m, table, summary, say('промах повз усі кулі', 'промах мимо всех шаров', 'no ball hit'));
  }

  st.broken = true;
  f.ballInHand = false;
  f.hand = undefined;
  const n = record.potted.length;
  if (n) {
    st.shelf[shooter].push(...record.potted);
    summary.points = n;
    stats.pots += n;
    f.currentBreak += n;
    if (f.currentBreak > stats.highBreak) stats.highBreak = f.currentBreak;
    summary.text = glue(say('У лузі ', 'В лузе ', 'Potted '), ballCount(n), '.');
  } else {
    summary.text = say('Повз лузу.', 'Мимо лузы.', 'No pot.');
    pass(m);
  }
  tally(m);
  if (m.settings.mode === 'practice') {
    // One ball alone has nothing left to hit.
    if (f.balls.filter((b) => b.on).length < 2) {
      summary.text = say('Стіл очищено.', 'Стол очищен.', 'Table cleared.');
      return finish(m, shooter, summary);
    }
  } else if (st.shelf[shooter].length >= PYRAMID_WIN) {
    summary.text = glue(summary.text, say(' Партію виграно!', ' Партия выиграна!', ' Frame won!'));
    return finish(m, shooter, summary);
  }
  m.lastShot = summary;
  m.seq++;
  return m;
}

export function pyramidTimeOut(prev: MatchState, table: TableGeometry): MatchState {
  const m = cloneMatch(prev);
  const summary: ShotSummary = { seat: m.frame.turn, points: 0, potted: [], foul: null, text: null, freeBallUsed: false };
  return penalise(m, table, summary, say('час вийшов', 'время вышло', 'out of time'));
}

function penalise(m: MatchState, table: TableGeometry, summary: ShotSummary, reason: Text): MatchState {
  const f = m.frame;
  const st = f.pyramid ??= newPyramid();
  m.stats[f.turn].fouls++;
  summary.foul = { penalty: 0, reason };
  let after: Text | null = null;
  if (!st.broken) {
    returnCue(table, f.balls);
    f.ballInHand = true;
    f.hand = 'kitchen';
  } else if (m.settings.mode !== 'practice') {
    const back = st.shelf[f.turn].pop();
    if (back !== undefined) {
      spot(table, f.balls, f.balls[back]);
      after = say(' Одна куля повертається на стіл.', ' Один шар возвращается на стол.', ' One ball goes back on the table.');
    }
  }
  summary.text = glue(say('Фол: ', 'Фол: ', 'Foul: '), reason, '.', after);
  pass(m);
  tally(m);
  m.lastShot = summary;
  m.seq++;
  return m;
}

function pass(m: MatchState) {
  const f = m.frame;
  f.currentBreak = 0;
  if (m.settings.mode === 'practice') return;
  endVisit(m, f.turn);
  f.turn = (1 - f.turn) as Seat;
}

function tally(m: MatchState) {
  const shelf = m.frame.pyramid!.shelf;
  m.frame.scores = [shelf[0].length, shelf[1].length];
}
