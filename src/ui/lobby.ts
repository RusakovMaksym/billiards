// The lobby sits over the live table, so the host sees cloth and party rules change behind it.

import QRCode from 'qrcode';
import { chairCount, type MatchSettings, type Mutators, type Seat } from '../core/rules';
import type { Session } from '../net/session';
import { raceTo } from '../core/ru';
import { profileForWire, savePrefs } from '../prefs';
import { TABLE_THEMES } from '../render/themes';
import { chipGroup, copyText, h, toast } from './dom';
import { icon } from './icons';
import { openProfile, switchRow } from './profile';

const MUTATORS: Array<{ key: keyof Mutators; name: string; text: string }> = [
  { key: 'bigPockets', name: 'Лузы-вёдра', text: 'Лузы почти в полтора раза шире. Для новичков и дальних ударов.' },
  { key: 'iceCloth', name: 'Ледяное сукно', text: 'Трение меньше половины обычного. Шары всё катятся и катятся.' },
  { key: 'rubberCushions', name: 'Резиновые борта', text: 'Борта возвращают почти всю силу удара.' },
  { key: 'miniBalls', name: 'Мини-шары', text: 'Шары на пятую часть меньше, а лузы кажутся огромными.' },
];

export function inviteUrl(code: string) {
  return `${location.origin}${location.pathname}#/t/${code}`;
}

export function buildLobby(session: Session, hooks: { leave(): void; preview(s: MatchSettings): void; tab: 'players' | 'rules'; selectTab(tab: 'players' | 'rules'): void }): HTMLElement {
  const room = session.room!;
  const me = session.you;
  const isHost = room.hostId === me;
  const s = room.settings;
  const url = inviteUrl(room.code);

  const update = (patch: Partial<MatchSettings>) => {
    const next: MatchSettings = { ...s, ...patch, mutators: { ...s.mutators, ...(patch.mutators ?? {}) } };
    savePrefs({ lastSettings: next });
    hooks.preview(next);
    session.send({ t: 'settings', settings: next });
  };

  // ---- invite
  const qr = h('div.qr', { title: 'Наведите камеру телефона, чтобы войти' });
  const qrImg = h('img', { alt: 'QR-код с приглашением', width: 84, height: 84 }) as HTMLImageElement;
  qr.append(qrImg);
  QRCode.toDataURL(url, { margin: 0, width: 168, color: { dark: '#0b110f', light: '#f1f5f2' } })
    .then((d) => { qrImg.src = d; })
    .catch(() => qr.remove());

  const shareText = `Присоединяйся! ${s.game === 'pool8' ? 'Играем в пул' : 'Играем в снукер'}:`;
  const invite = h('section.invite', { 'aria-label': 'Приглашение' },
    h('div', { style: 'display:grid; gap:10px; min-width:0' },
      h('div', {}, h('div.label', {}, 'Код стола'), h('div.code', {}, room.code)),
      h('div.link-box', {}, url.replace(/^https?:\/\//, '')),
      h('div.row', {},
        h('button.btn.btn-sm', { type: 'button', onclick: async () => toast((await copyText(url)) ? 'Ссылка скопирована.' : 'Не удалось скопировать. Выделите ссылку вручную.') }, icon('copy', 16), 'Копировать'),
        'share' in navigator
          ? h('button.btn.btn-sm', { type: 'button', onclick: () => navigator.share({ title: 'Obsidian', text: shareText, url }).catch(() => {}) }, icon('share', 16), 'Поделиться')
          : null,
      ),
    ),
    qr,
  );

  // ---- chairs, grouped by side: chairs are [A1, B1, A2, B2]
  const memberById = (id: string | null) => room.members.find((m) => m.id === id);
  const n = chairCount(s);
  const mine = room.seats.slice(0, n).indexOf(me);
  const chairEl = (chair: number) => {
    const mem = memberById(room.seats[chair]);
    if (mem) {
      const tags = [mem.id === me ? 'Вы' : '', mem.id === room.hostId ? 'Хозяин стола' : '', mem.connected ? '' : 'Не на связи'].filter(Boolean).join(' · ');
      return h('div.seat.taken', {},
        h('span.avatar', {}, mem.avatar),
        h('span.nm', {}, mem.name),
        h('small', {}, tags || 'На месте'),
        mem.id === me ? h('button.link', { type: 'button', onclick: () => session.send({ t: 'sit', seat: null }) }, 'Освободить место') : null,
      );
    }
    return h('div.seat', {},
      h('span.empty-ring', { 'aria-hidden': 'true' }, icon('user', 18)),
      h('small', {}, 'Свободно'),
      h('button.btn.btn-sm', { type: 'button', onclick: () => session.send({ t: 'sit', seat: chair }) }, mine === -1 ? 'Сесть сюда' : 'Пересесть'),
    );
  };
  const seats = s.mode === 'practice'
    ? h('div.seats.one', {}, chairEl(0))
    : h('div.sides', {},
      ...([0, 1] as Seat[]).map((side) => h('div.side', {},
        h('div.side-name', {}, n === 4 ? `Команда ${side === 0 ? 'А' : 'Б'}` : `Игрок ${side + 1}`),
        chairEl(side),
        n === 4 ? chairEl(side + 2) : null,
      )),
    );
  const watchers = room.members.filter((m) => !room.seats.slice(0, n).includes(m.id) && m.connected);
  const seated = room.seats.slice(0, n).filter(Boolean).length;

  // ---- settings
  const settings = matchSettings(s, update, !isHost);
  if (!isHost) settings.prepend(h('p.status-line', {}, 'Правила выбирает хозяин стола.'));

  const startBtn = isHost
    ? h('button.btn.btn-gold.btn-lg.btn-block', { type: 'button', disabled: seated < n, onclick: () => session.send({ t: 'start' }) },
      seated < n ? `Ждём игроков: ${seated} из ${n}` : h('span', { style: 'display:inline-flex;gap:8px;align-items:center' }, icon('play', 18), 'Начать матч'))
    : h('p.status-line', {}, `Матч начинает ${memberById(room.hostId)?.name ?? 'хозяин стола'}. Ждём.`);

  const tabs = h('div.tabs.lobby-tabs', { role: 'tablist', 'aria-label': 'Настройка стола' }, ...(['players', 'rules'] as const).map((tab) =>
    h('button', { id: `lobby-${tab}-tab`, type: 'button', role: 'tab', tabindex: hooks.tab === tab ? 0 : -1, 'aria-selected': String(hooks.tab === tab), 'aria-controls': `lobby-${tab}-panel`, onclick: () => hooks.selectTab(tab), onkeydown: (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); hooks.selectTab(tab === 'players' ? 'rules' : 'players');
    } }, tab === 'players' ? 'Игроки' : 'Правила стола')));
  const players = h('div.lobby-players', {}, invite, seats,
    watchers.length ? h('div.watchers', {}, icon('eye', 16), `Зрители: ${watchers.map((w) => w.name).join(', ')}`) : null,
    h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => openProfile({ onChange: () => session.send({ t: 'profile', profile: profileForWire() }) }) }, icon('edit', 16), 'Изменить профиль'));

  return h('aside.lobby.panel', { 'aria-label': 'Подготовка к игре' },
    h('div.lobby-head', {},
      h('div', {},
        h('h1', {}, isHost ? 'Ваш стол открыт' : `Стол игрока ${memberById(room.hostId)?.name ?? 'Друг'}`),
        isHost ? h('p.lede-sm', {}, n === 4 ? 'Отправьте ссылку трём друзьям. Они займут свободные места, остальные будут зрителями.' : 'Отправьте ссылку другу. Первый гость сядет напротив вас, остальные будут зрителями.') : null,
      ),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Выйти из-за стола', title: 'Выйти', onclick: () => hooks.leave() }, icon('logout', 18)),
    ),
    tabs,
    h('div.lobby-content', { role: 'tabpanel', id: `lobby-${hooks.tab}-panel`, 'aria-labelledby': `lobby-${hooks.tab}-tab` }, hooks.tab === 'players' ? players : settings),
    h('div.lobby-foot', {}, h('span', {}, `${s.game === 'pool8' ? 'Пул-восьмёрка' : 'Снукер'} / ${s.teamSize === 2 ? '2 на 2' : '1 на 1'} / ${raceTo(s.bestOf)}`), startBtn),
  );
}

let moreOpen = false;

/** The rules form. The few that matter come first; everything else waits under "Ещё". */
export function matchSettings(s: MatchSettings, update: (patch: Partial<MatchSettings>) => void, ro = false): HTMLElement {
  const pool = s.game === 'pool8';
  const wheel = h('input', { type: 'checkbox', role: 'switch', 'aria-label': 'Колесо наводки', checked: s.fineAim, disabled: ro, onchange: (e: Event) => update({ fineAim: (e.target as HTMLInputElement).checked }) });
  return h('section.settings', {},
    option('Побед в матче', chipGroup([1, 3, 5, 7].map((k) => ({ value: k, label: String((k + 1) / 2) })), s.bestOf, (v) => update({ bestOf: v }), ro)),
    option('Время на удар', chipGroup([0, 20, 30, 60].map((k) => ({ value: k, label: k ? `${k} с` : 'Любое' })), s.shotClock, (v) => update({ shotClock: v }), ro)),
    option('Линия прицела', chipGroup([
      { value: 'full', label: 'Полная' }, { value: 'ghost', label: 'Средняя' }, { value: 'line', label: 'Короткая' }, { value: 'off', label: 'Нет' },
    ] as const, s.aimGuide, (v) => update({ aimGuide: v }), ro)),
    option('Колесо наводки', h('label.switch.bare', {}, wheel)),
    option('Сукно', swatches(s.tableTheme, (id) => update({ tableTheme: id }), ro)),
    h('details.more', { open: moreOpen, ontoggle: (e: Event) => { moreOpen = (e.currentTarget as HTMLDetailsElement).open; } },
      h('summary', {}, 'Ещё', icon('chevron', 16)),
      option('Игра', chipGroup([
        { value: 'pool8', label: 'Пул-восьмёрка' }, { value: 'snooker', label: 'Снукер' },
      ] as const, s.game ?? 'pool8', (v) => update({ game: v }), ro)),
      option('Игроки', chipGroup([
        { value: 1, label: '1 на 1' }, { value: 2, label: '2 на 2' },
      ], s.teamSize ?? 1, (v) => update({ teamSize: v }), ro)),
      ...(pool ? [] : [
        option('Красные шары', chipGroup([15, 10, 6, 3].map((k) => ({ value: k, label: String(k) })), s.reds, (v) => update({ reds: v }), ro)),
        switchRow('Свободный шар', 'Если после фола соперника прямой удар закрыт, играть можно любой шар.', s.freeBall, (v) => update({ freeBall: v }), ro),
        switchRow('Повторный удар', 'После фола можно заставить нарушителя бить снова.', s.playAgain, (v) => update({ playAgain: v }), ro),
      ]),
      ...MUTATORS.map((m) => switchRow(m.name, m.text, s.mutators[m.key], (v) => update({ mutators: { ...s.mutators, [m.key]: v } }), ro)),
    ),
  );
}

function option(name: string, control: HTMLElement) {
  return h('div.option', { role: 'group', 'aria-label': name }, h('span', {}, name), control);
}

function swatches(current: string, onPick: (id: string) => void, disabled: boolean) {
  const wrap = h('div.swatches', { role: 'group', 'aria-label': 'Цвет сукна' });
  for (const t of TABLE_THEMES) {
    wrap.append(h('button.swatch', {
      type: 'button',
      title: t.name,
      'aria-label': t.name,
      'aria-pressed': String(t.id === current),
      disabled,
      style: `background: radial-gradient(circle at 40% 35%, ${t.clothLight}, ${t.cloth} 70%); box-shadow: inset 0 0 0 4px ${t.rail}, inset 0 0 0 5px ${t.trim}`,
      onclick: () => onPick(t.id),
    }));
  }
  return wrap;
}
