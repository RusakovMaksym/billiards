import type { BallKind } from './table';

/** Russian plural: ru(3, 'шар', 'шара', 'шаров') → '3 шара'. */
export function ru(n: number, one: string, few: string, many: string): string {
  const d = Math.abs(n) % 10, h = Math.abs(n) % 100;
  return `${n} ${d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many}`;
}

export const BALL_NAME: Record<BallKind, string> = {
  cue: 'биток', red: 'красный', yellow: 'жёлтый', green: 'зелёный', brown: 'коричневый',
  blue: 'синий', pink: 'розовый', black: 'чёрный', pool: 'шар',
};

export const GROUP_NAME = { solid: 'сплошные', stripe: 'полосатые' } as const;

/** "Best of 5" is a race to 3. */
export const raceTo = (bestOf: number) => (bestOf === 1 ? 'Одна партия' : `До ${Math.floor(bestOf / 2) + 1} побед`);
