// Three languages, side by side at the place they are used: tr('українською', 'по-русски', 'in English').
// Text made by the host (fouls, notices) travels in all three, so everyone at a table reads their own.

import type { BallKind, Game } from './table';

export type Lang = 'uk' | 'ru' | 'en';
export type Text = Record<Lang, string>;

export const LANGS: ReadonlyArray<{ id: Lang; short: string; name: string }> = [
  { id: 'uk', short: 'Укр', name: 'Українська' },
  { id: 'ru', short: 'Рус', name: 'Русский' },
  { id: 'en', short: 'Eng', name: 'English' },
];

export const DEFAULT_LANG: Lang = 'uk';
export const isLang = (x: unknown): x is Lang => LANGS.some((l) => l.id === x);

let current: Lang = DEFAULT_LANG;
export const lang = () => current;
export function setLang(l: Lang) { current = l; }

/** The version for this screen's language. */
export const tr = (uk: string, ru: string, en: string): string => (current === 'uk' ? uk : current === 'ru' ? ru : en);

/** All three versions, to be read later or on another phone. */
export const say = (uk: string, ru: string, en: string): Text => ({ uk, ru, en });

/** Join pieces into one text; plain strings and numbers are the same in every language. */
export function glue(...parts: Array<Text | string | number | null>): Text {
  const one = (l: Lang) => parts.map((p) => (p === null ? '' : typeof p === 'object' ? p[l] : p)).join('').trim();
  return say(one('uk'), one('ru'), one('en'));
}

export const list = (parts: Text[]): Text => glue(...parts.flatMap((p, i) => (i ? [', ', p] : [p])));

/** Texts from the network are only as good as their sender, so anything unexpected reads as empty. */
export function read(x: Text | null | undefined): string {
  const s: unknown = x?.[current];
  return typeof s === 'string' ? s : '';
}

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const capText = (x: Text): Text => say(cap(x.uk), cap(x.ru), cap(x.en));

/** 1 шар, 2 шара, 5 шаров: Ukrainian and Russian count the same way. */
function slavic(n: number, [one, few, many]: readonly [string, string, string]): string {
  const d = Math.abs(n) % 10, h = Math.abs(n) % 100;
  return `${n} ${d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many}`;
}

export const balls = (n: number): Text => say(
  slavic(n, ['куля', 'кулі', 'куль']), slavic(n, ['шар', 'шара', 'шаров']), `${n} ${n === 1 ? 'ball' : 'balls'}`);
export const points = (n: number): Text => say(
  slavic(n, ['очко', 'очки', 'очок']), slavic(n, ['очко', 'очка', 'очков']), `${n} ${n === 1 ? 'point' : 'points'}`);

export const BALL_NAME: Record<BallKind, Text> = {
  cue: say('биток', 'биток', 'cue ball'),
  red: say('червона', 'красный', 'red'),
  yellow: say('жовта', 'жёлтый', 'yellow'),
  green: say('зелена', 'зелёный', 'green'),
  brown: say('коричнева', 'коричневый', 'brown'),
  blue: say('синя', 'синий', 'blue'),
  pink: say('рожева', 'розовый', 'pink'),
  black: say('чорна', 'чёрный', 'black'),
  pool: say('куля', 'шар', 'ball'),
};

export const GROUP_NAME = {
  solid: say('суцільні', 'сплошные', 'solids'),
  stripe: say('смугасті', 'полосатые', 'stripes'),
} as const;

export const gameName = (g: Game): string =>
  g === 'pool8' ? tr('Пул-вісімка', 'Пул-восьмёрка', '8-ball pool') : g === 'pyramid' ? tr('Піраміда', 'Пирамида', 'Pyramid') : tr('Снукер', 'Снукер', 'Snooker');

/** "Best of 5" is a race to 3. */
export const raceTo = (bestOf: number) => {
  const n = Math.floor(bestOf / 2) + 1;
  return bestOf === 1 ? tr('Одна партія', 'Одна партия', 'Single frame') : tr(`До ${n} перемог`, `До ${n} побед`, `First to ${n}`);
};
