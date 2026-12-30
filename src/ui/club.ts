// The front door: who you are, the rules, and a way to the table. It fits one phone screen.

import type { BotLevel } from '../core/ai';
import type { MatchSettings } from '../core/rules';
import { AVATARS } from '../render/themes';
import { normalizeCode } from '../net/protocol';
import { prefs, savePrefs } from '../prefs';
import { unlockAudio } from '../audio/sound';
import { h } from './dom';
import { icon } from './icons';
import { openProfile, maybeShowHowTo } from './profile';
import { mountDialog } from './dialog';
import { matchSettings } from './lobby';
import { REPO_URL } from './sharecard';

export interface HomeActions {
  host(): void;
  join(code: string): void;
  practice(): void;
  bot(level: BotLevel): void;
  passAndPlay(second: { name: string; avatar: string }): void;
}

export function renderHome(root: HTMLElement, actions: HomeActions, notice?: string): () => void {
  const name = h('input.input', { id: 'player-name', 'aria-label': 'Ваше имя', maxlength: 20, placeholder: 'Ваше имя', autocomplete: 'nickname', value: prefs().profile.name }) as HTMLInputElement;
  const avatar = h('button.avatar', { type: 'button', 'aria-label': 'Изменить профиль', onclick: () => openProfile({ onChange: paint }) });
  const error = h('p.form-error', { id: 'home-error', role: 'alert', hidden: !notice }, notice ?? '');
  const code = h('input.input.code-input', { id: 'table-code', 'aria-label': 'Код стола или ссылка', placeholder: 'Код стола', maxlength: 80, 'aria-describedby': 'home-error', autocapitalize: 'characters', autocomplete: 'off', spellcheck: false }) as HTMLInputElement;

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
    if (!prefs().profile.name.trim()) return fail(name, 'Введите имя, чтобы друзья вас узнали.');
    unlockAudio(); go();
  };
  const join = (e: Event) => {
    e.preventDefault();
    const raw = code.value.trim();
    const candidate = raw.match(/\/t\/([A-Za-z0-9]{6})\/?(?:[?#].*)?$/)?.[1] ?? raw.replace(/[\s-]/g, '');
    if (!/^[A-Za-z0-9]{6}$/.test(candidate)) return fail(code, 'Введите код стола из шести символов или вставьте ссылку.');
    online(() => actions.join(normalizeCode(candidate)));
  };
  const passAndPlay = () => {
    unlockAudio();
    const other = AVATARS.filter((a) => a !== prefs().profile.avatar);
    actions.passAndPlay({ name: 'Игрок 2', avatar: other[Math.floor(Math.random() * other.length)] });
  };

  const site = h('div.home', {}, h('main.home-card', {},
    h('h1', {}, 'Бильярд'),
    h('div.home-row', {}, avatar, name, h('button.btn', { type: 'button', onclick: openSettings }, icon('sliders', 18), 'Настройки')),
    h('button.btn.btn-gold.btn-lg.btn-block', { type: 'button', onclick: () => online(actions.host) }, 'Создать стол'),
    h('form.home-row', { onsubmit: join }, code, h('button.btn', { type: 'submit' }, 'Войти')),
    error,
    h('div.home-modes', {},
      h('button.btn', { type: 'button', onclick: passAndPlay }, icon('swap', 18), 'На одном телефоне'),
      h('button.btn', { type: 'button', onclick: () => pickBot(actions.bot) }, icon('bot', 18), 'Компьютер'),
      h('button.btn', { type: 'button', onclick: () => { unlockAudio(); actions.practice(); } }, icon('target', 18), 'Тренировка')),
    h('p.home-foot', {}, h('button.link', { type: 'button', onclick: () => maybeShowHowTo(true) }, 'Как играть'),
      h('a', { href: REPO_URL, target: '_blank', rel: 'noopener' }, 'На основе Obsidian'))));
  root.append(site);
  return () => site.remove();
}

function dialog(title: string, ...body: HTMLElement[]) {
  const scrim = h('div.scrim');
  const card = h('div.card.panel', { role: 'dialog', 'aria-labelledby': 'dialog-title' },
    h('div.card-head', {}, h('h2', { id: 'dialog-title' }, title), h('button.icon-btn', { type: 'button', 'aria-label': 'Закрыть', onclick: () => close() }, icon('x'))),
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
    box.replaceChildren(matchSettings(prefs().lastSettings, (patch: Partial<MatchSettings>) => { savePrefs({ lastSettings: { ...prefs().lastSettings, ...patch } }); paint(); }));
    if (at >= 0) (box.querySelectorAll('button, input, summary')[at] as HTMLElement | undefined)?.focus({ preventScroll: true });
  };
  paint();
  dialog('Настройки', box);
}

function pickBot(play: (level: BotLevel) => void) {
  const close = dialog('Игра с компьютером', h('div.home-modes', {}, ...([['easy', 'Легко'], ['medium', 'Средне'], ['hard', 'Сложно']] as const).map(([level, label]) =>
    h('button.btn.btn-lg', { type: 'button', onclick: () => { savePrefs({ lastBot: level }); unlockAudio(); close(); play(level); } }, label))));
}
