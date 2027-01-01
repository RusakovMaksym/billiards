// The front door: who you are, the rules, and a way to the table. It fits one phone screen.

import type { BotLevel } from '../core/ai';
import type { MatchSettings } from '../core/rules';
import { tr } from '../core/i18n';
import { AVATARS } from '../render/themes';
import { normalizeCode } from '../net/protocol';
import { prefs, savePrefs } from '../prefs';
import { unlockAudio } from '../audio/sound';
import { h } from './dom';
import { langSwitch } from './langs';
import { icon } from './icons';
import { openProfile, maybeShowHowTo } from './profile';
import { mountDialog } from './dialog';
import { matchSettings } from './lobby';
import { REPO_URL } from './sharecard';

export interface HomeActions {
  /** Draw this screen again, after a change of language. */
  redraw(): void;
  host(): void;
  join(code: string): void;
  /** Code of the table this device was at, if it can be returned to. */
  back: string | null;
  rejoin(code: string): void;
  practice(): void;
  bot(level: BotLevel): void;
  passAndPlay(second: { name: string; avatar: string }): void;
}

export function renderHome(root: HTMLElement, actions: HomeActions, notice?: string): () => void {
  const name = h('input.input', { id: 'player-name', 'aria-label': tr('Ваше ім’я', 'Ваше имя', 'Your name'), maxlength: 20, placeholder: tr('Ваше ім’я', 'Ваше имя', 'Your name'), autocomplete: 'nickname', value: prefs().profile.name }) as HTMLInputElement;
  const avatar = h('button.avatar', { type: 'button', 'aria-label': tr('Змінити профіль', 'Изменить профиль', 'Edit profile'), onclick: () => openProfile({ onChange: paint }) });
  const error = h('p.form-error', { id: 'home-error', role: 'alert', hidden: !notice }, notice ?? '');
  const code = h('input.input.code-input', { id: 'table-code', 'aria-label': tr('Код столу або посилання', 'Код стола или ссылка', 'Table code or link'), placeholder: tr('Код столу', 'Код стола', 'Table code'), maxlength: 80, 'aria-describedby': 'home-error', autocapitalize: 'characters', autocomplete: 'off', spellcheck: false }) as HTMLInputElement;

  function paint() {
    avatar.textContent = prefs().profile.avatar;
    name.value = prefs().profile.name;
  }
  paint();
  const fail = (field: HTMLInputElement, text: string) => {
    error.textContent = text; error.hidden = false;
    field.setAttribute('aria-invalid', 'true'); field.focus();
  };
  for (const field of [name, code]) field.addEventListener('input', () => { field.removeAttribute('aria-invalid'); error.hidden = true; });
  name.addEventListener('input', () => savePrefs({ profile: { ...prefs().profile, name: name.value.trim() } }));

  /** Friends across the network need to know who is who; on your own device a name is optional. */
  const online = (go: () => void) => {
    if (!prefs().profile.name.trim()) return fail(name, tr('Введіть ім’я, щоб друзі вас упізнали.', 'Введите имя, чтобы друзья вас узнали.', 'Enter a name so your friends know it is you.'));
    unlockAudio(); go();
  };
  const join = (e: Event) => {
    e.preventDefault();
    const raw = code.value.trim();
    const candidate = raw.match(/\/t\/([A-Za-z0-9]{6})\/?(?:[?#].*)?$/)?.[1] ?? raw.replace(/[\s-]/g, '');
    if (!/^[A-Za-z0-9]{6}$/.test(candidate)) return fail(code, tr('Введіть код столу із шести символів або вставте посилання.', 'Введите код стола из шести символов или вставьте ссылку.', 'Enter the six-character table code or paste the link.'));
    online(() => actions.join(normalizeCode(candidate)));
  };
  const passAndPlay = () => {
    unlockAudio();
    const other = AVATARS.filter((a) => a !== prefs().profile.avatar);
    actions.passAndPlay({ name: tr('Гравець 2', 'Игрок 2', 'Player 2'), avatar: other[Math.floor(Math.random() * other.length)] });
  };

  const games = h('div.langs.games', { role: 'group', 'aria-label': tr('Гра', 'Игра', 'Game') });
  const paintGames = () => games.replaceChildren(...([['pool8', tr('Пул', 'Пул', 'Pool')], ['pyramid', tr('Піраміда', 'Пирамида', 'Pyramid')], ['snooker', tr('Снукер', 'Снукер', 'Snooker')]] as const).map(([game, label]) =>
    h('button', {
      type: 'button', 'aria-pressed': String(prefs().lastSettings.game === game),
      onclick: () => {
        savePrefs({ lastSettings: { ...prefs().lastSettings, game } });
        paintGames();
        games.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
      },
    }, label)));
  paintGames();

  const site = h('div.home', {}, h('main.home-card', {},
    h('div.home-top', {}, h('h1.sr-only', {}, tr('Більярд', 'Бильярд', 'Billiards')), games, langSwitch(actions.redraw)),
    h('div.home-row', {}, avatar, name, h('button.btn', { type: 'button', onclick: openSettings }, icon('sliders', 18), tr('Налаштування', 'Настройки', 'Settings'))),
    actions.back
      ? h('div.home-row.home-back', {},
        h('button.btn.btn-gold', { type: 'button', onclick: () => online(() => actions.rejoin(actions.back!)) }, tr(`Повернутися за стіл ${actions.back}`, `Вернуться за стол ${actions.back}`, `Back to table ${actions.back}`)),
        h('button.btn', { type: 'button', onclick: () => online(actions.host) }, tr('Новий стіл', 'Новый стол', 'New table')))
      : h('button.btn.btn-gold.btn-lg.btn-block', { type: 'button', onclick: () => online(actions.host) }, tr('Створити стіл', 'Создать стол', 'Create a table')),
    h('form.home-row', { onsubmit: join }, code, h('button.btn', { type: 'submit' }, tr('Увійти', 'Войти', 'Join'))),
    error,
    h('div.home-modes', {},
      h('button.btn', { type: 'button', onclick: passAndPlay }, icon('swap', 18), tr('На одному телефоні', 'На одном телефоне', 'One phone')),
      h('button.btn', { type: 'button', onclick: () => pickBot(actions.bot) }, icon('bot', 18), tr('Комп’ютер', 'Компьютер', 'Computer')),
      h('button.btn', { type: 'button', onclick: () => { unlockAudio(); actions.practice(); } }, icon('target', 18), tr('Тренування', 'Тренировка', 'Practice'))),
    h('p.home-foot', {}, h('button.link', { type: 'button', onclick: () => maybeShowHowTo(true) }, tr('Як грати', 'Как играть', 'How to play')),
      h('a', { href: REPO_URL, target: '_blank', rel: 'noopener' }, tr('На основі Obsidian', 'На основе Obsidian', 'Based on Obsidian')))));
  root.append(site);
  return () => site.remove();
}

function dialog(title: string, ...body: HTMLElement[]) {
  const scrim = h('div.scrim');
  const card = h('div.card.panel', { role: 'dialog', 'aria-labelledby': 'dialog-title' },
    h('div.card-head', {}, h('h2', { id: 'dialog-title' }, title), h('button.icon-btn', { type: 'button', 'aria-label': tr('Закрити', 'Закрыть', 'Close'), onclick: () => close() }, icon('x'))),
    ...body);
  scrim.append(card);
  const close = mountDialog(scrim, () => close());
  return close;
}

function openSettings() {
  const box = h('div');
  const paint = () => {
    // Redrawn after every choice; keep the keyboard where it was.
    const at = [...box.querySelectorAll('button, input, summary')].indexOf(document.activeElement!);
    box.replaceChildren(matchSettings(prefs().lastSettings, (patch: Partial<MatchSettings>) => { savePrefs({ lastSettings: { ...prefs().lastSettings, ...patch } }); paint(); }, false, false));
    if (at >= 0) (box.querySelectorAll('button, input, summary')[at] as HTMLElement | undefined)?.focus({ preventScroll: true });
  };
  paint();
  dialog(tr('Налаштування', 'Настройки', 'Settings'), box);
}

function pickBot(play: (level: BotLevel) => void) {
  const close = dialog(tr('Гра з комп’ютером', 'Игра с компьютером', 'Play the computer'), h('div.home-modes', {}, ...([['easy', tr('Легко', 'Легко', 'Easy')], ['medium', tr('Середньо', 'Средне', 'Medium')], ['hard', tr('Складно', 'Сложно', 'Hard')]] as const).map(([level, label]) =>
    h('button.btn.btn-lg', { type: 'button', onclick: () => { savePrefs({ lastBot: level }); unlockAudio(); close(); play(level); } }, label))));
}
