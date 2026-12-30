// The lobby sits over the live table, so the host sees cloth and party rules change behind it.

import QRCode from 'qrcode';
import { GAMES } from '../core/table';
import { chairCount, type MatchSettings, type Mutators, type Seat } from '../core/rules';
import type { Session } from '../net/session';
import { gameName, raceTo, read, say, tr, type Text } from '../core/i18n';
import { profileForWire, savePrefs } from '../prefs';
import { TABLE_THEMES } from '../render/themes';
import { chipGroup, copyText, h, toast } from './dom';
import { icon } from './icons';
import { openProfile, switchRow } from './profile';

const MUTATORS: Array<{ key: keyof Mutators; name: Text; text: Text }> = [
  { key: 'bigPockets', name: say('Лузи-відра', 'Лузы-вёдра', 'Bucket pockets'), text: say('Лузи майже в півтора раза ширші. Для новачків і дальніх ударів.', 'Лузы почти в полтора раза шире. Для новичков и дальних ударов.', 'Pockets almost half as wide again. For beginners and long shots.') },
  { key: 'iceCloth', name: say('Крижане сукно', 'Ледяное сукно', 'Ice cloth'), text: say('Тертя менше половини звичайного. Кулі все котяться й котяться.', 'Трение меньше половины обычного. Шары всё катятся и катятся.', 'Less than half the usual friction. Balls roll and roll.') },
  { key: 'rubberCushions', name: say('Гумові борти', 'Резиновые борта', 'Rubber cushions'), text: say('Борти повертають майже всю силу удару.', 'Борта возвращают почти всю силу удара.', 'Cushions give back almost all the speed.') },
  { key: 'miniBalls', name: say('Міні-кулі', 'Мини-шары', 'Mini balls'), text: say('Кулі на п’яту частину менші, а лузи здаються величезними.', 'Шары на пятую часть меньше, а лузы кажутся огромными.', 'Balls a fifth smaller, so the pockets look huge.') },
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
  const qr = h('div.qr', { title: tr('Наведіть камеру телефона, щоб увійти', 'Наведите камеру телефона, чтобы войти', 'Point a phone camera here to join') });
  const qrImg = h('img', { alt: tr('QR-код із запрошенням', 'QR-код с приглашением', 'Invitation QR code'), width: 84, height: 84 }) as HTMLImageElement;
  qr.append(qrImg);
  QRCode.toDataURL(url, { margin: 0, width: 168, color: { dark: '#0b110f', light: '#f1f5f2' } })
    .then((d) => { qrImg.src = d; })
    .catch(() => qr.remove());

  const shareText = s.game === 'pool8' ? tr('Приєднуйся! Граємо в пул:', 'Присоединяйся! Играем в пул:', 'Join me for a game of pool:')
    : s.game === 'pyramid' ? tr('Приєднуйся! Граємо в піраміду:', 'Присоединяйся! Играем в пирамиду:', 'Join me for a game of pyramid:')
      : tr('Приєднуйся! Граємо в снукер:', 'Присоединяйся! Играем в снукер:', 'Join me for a game of snooker:');
  const invite = h('section.invite', { 'aria-label': tr('Запрошення', 'Приглашение', 'Invitation') },
    h('div', { style: 'display:grid; gap:10px; min-width:0' },
      h('div', {}, h('div.label', {}, tr('Код столу', 'Код стола', 'Table code')), h('div.code', {}, room.code)),
      h('div.link-box', {}, url.replace(/^https?:\/\//, '')),
      h('div.row', {},
        h('button.btn.btn-sm', { type: 'button', onclick: async () => toast((await copyText(url)) ? tr('Посилання скопійовано.', 'Ссылка скопирована.', 'Link copied.') : tr('Не вдалося скопіювати. Виділіть посилання вручну.', 'Не удалось скопировать. Выделите ссылку вручную.', 'Could not copy. Select the link by hand.')) }, icon('copy', 16), tr('Копіювати', 'Копировать', 'Copy')),
        'share' in navigator
          ? h('button.btn.btn-sm', { type: 'button', onclick: () => navigator.share({ title: 'Obsidian', text: shareText, url }).catch(() => {}) }, icon('share', 16), tr('Поділитися', 'Поделиться', 'Share'))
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
      const tags = [mem.id === me ? tr('Ви', 'Вы', 'You') : '', mem.id === room.hostId ? tr('Господар столу', 'Хозяин стола', 'Host') : '', mem.connected ? '' : tr('Не на зв’язку', 'Не на связи', 'Offline')].filter(Boolean).join(' · ');
      return h('div.seat.taken', {},
        h('span.avatar', {}, mem.avatar),
        h('span.nm', {}, mem.name),
        h('small', {}, tags || tr('На місці', 'На месте', 'Ready')),
        mem.id === me ? h('button.link', { type: 'button', onclick: () => session.send({ t: 'sit', seat: null }) }, tr('Звільнити місце', 'Освободить место', 'Leave seat')) : null,
      );
    }
    return h('div.seat', {},
      h('span.empty-ring', { 'aria-hidden': 'true' }, icon('user', 18)),
      h('small', {}, tr('Вільно', 'Свободно', 'Free')),
      h('button.btn.btn-sm', { type: 'button', onclick: () => session.send({ t: 'sit', seat: chair }) }, mine === -1 ? tr('Сісти сюди', 'Сесть сюда', 'Sit here') : tr('Пересісти', 'Пересесть', 'Move here')),
    );
  };
  const seats = s.mode === 'practice'
    ? h('div.seats.one', {}, chairEl(0))
    : h('div.sides', {},
      ...([0, 1] as Seat[]).map((side) => h('div.side', {},
        h('div.side-name', {}, n === 4 ? tr(`Команда ${side === 0 ? 'А' : 'Б'}`, `Команда ${side === 0 ? 'А' : 'Б'}`, `Team ${side === 0 ? 'A' : 'B'}`) : tr(`Гравець ${side + 1}`, `Игрок ${side + 1}`, `Player ${side + 1}`)),
        chairEl(side),
        n === 4 ? chairEl(side + 2) : null,
      )),
    );
  const watchers = room.members.filter((m) => !room.seats.slice(0, n).includes(m.id) && m.connected);
  const seated = room.seats.slice(0, n).filter(Boolean).length;

  // ---- settings
  const settings = matchSettings(s, update, !isHost);
  if (!isHost) settings.prepend(h('p.status-line', {}, tr('Правила обирає господар столу.', 'Правила выбирает хозяин стола.', 'The host sets the rules.')));

  const startBtn = isHost
    ? h('button.btn.btn-gold.btn-lg.btn-block', { type: 'button', disabled: seated < n, onclick: () => session.send({ t: 'start' }) },
      seated < n ? tr(`Чекаємо гравців: ${seated} з ${n}`, `Ждём игроков: ${seated} из ${n}`, `Waiting for players: ${seated} of ${n}`) : h('span', { style: 'display:inline-flex;gap:8px;align-items:center' }, icon('play', 18), tr('Почати матч', 'Начать матч', 'Start the match')))
    : h('p.status-line', {}, tr(`Матч починає ${memberById(room.hostId)?.name ?? 'господар столу'}. Чекаємо.`, `Матч начинает ${memberById(room.hostId)?.name ?? 'хозяин стола'}. Ждём.`, `Waiting for ${memberById(room.hostId)?.name ?? 'the host'} to start.`));

  const tabs = h('div.tabs.lobby-tabs', { role: 'tablist', 'aria-label': tr('Налаштування столу', 'Настройка стола', 'Table setup') }, ...(['players', 'rules'] as const).map((tab) =>
    h('button', { id: `lobby-${tab}-tab`, type: 'button', role: 'tab', tabindex: hooks.tab === tab ? 0 : -1, 'aria-selected': String(hooks.tab === tab), 'aria-controls': `lobby-${tab}-panel`, onclick: () => hooks.selectTab(tab), onkeydown: (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault(); hooks.selectTab(tab === 'players' ? 'rules' : 'players');
    } }, tab === 'players' ? tr('Гравці', 'Игроки', 'Players') : tr('Правила столу', 'Правила стола', 'Table rules'))));
  const players = h('div.lobby-players', {}, invite, seats,
    watchers.length ? h('div.watchers', {}, icon('eye', 16), tr(`Глядачі: ${watchers.map((w) => w.name).join(', ')}`, `Зрители: ${watchers.map((w) => w.name).join(', ')}`, `Watching: ${watchers.map((w) => w.name).join(', ')}`)) : null,
    h('button.btn.btn-ghost.btn-sm', { type: 'button', onclick: () => openProfile({ onChange: () => session.send({ t: 'profile', profile: profileForWire() }) }) }, icon('edit', 16), tr('Змінити профіль', 'Изменить профиль', 'Edit profile')));

  return h('aside.lobby.panel', { 'aria-label': tr('Підготовка до гри', 'Подготовка к игре', 'Getting ready') },
    h('div.lobby-head', {},
      h('div', {},
        h('h1', {}, isHost ? tr('Ваш стіл відкрито', 'Ваш стол открыт', 'Your table is open') : tr(`Стіл гравця ${memberById(room.hostId)?.name ?? 'Друг'}`, `Стол игрока ${memberById(room.hostId)?.name ?? 'Друг'}`, `Table hosted by ${memberById(room.hostId)?.name ?? 'a friend'}`)),
        isHost ? h('p.lede-sm', {}, n === 4 ? tr('Надішліть посилання трьом друзям. Вони займуть вільні місця, решта будуть глядачами.', 'Отправьте ссылку трём друзьям. Они займут свободные места, остальные будут зрителями.', 'Send the link to three friends. They take the free seats; anyone else watches.') : tr('Надішліть посилання другові. Перший гість сяде навпроти вас, решта будуть глядачами.', 'Отправьте ссылку другу. Первый гость сядет напротив вас, остальные будут зрителями.', 'Send the link to a friend. The first guest sits opposite you; anyone else watches.')) : null,
      ),
      h('button.icon-btn', { type: 'button', 'aria-label': tr('Вийти з-за столу', 'Выйти из-за стола', 'Leave the table'), title: tr('Вийти', 'Выйти', 'Leave'), onclick: () => hooks.leave() }, icon('logout', 18)),
    ),
    tabs,
    h('div.lobby-content', { role: 'tabpanel', id: `lobby-${hooks.tab}-panel`, 'aria-labelledby': `lobby-${hooks.tab}-tab` }, hooks.tab === 'players' ? players : settings),
    h('div.lobby-foot', {}, h('span', {}, `${gameName(s.game)} / ${s.teamSize === 2 ? tr('2 на 2', '2 на 2', '2 v 2') : tr('1 на 1', '1 на 1', '1 v 1')} / ${raceTo(s.bestOf)}`), startBtn),
  );
}

let moreOpen = false;

/** The rules form. The few that matter come first; everything else waits under "Ещё". The front door picks the game itself. */
export function matchSettings(s: MatchSettings, update: (patch: Partial<MatchSettings>) => void, ro = false, pickGame = true): HTMLElement {
  const wheel = h('input', { type: 'checkbox', role: 'switch', 'aria-label': tr('Колесо наведення', 'Колесо наводки', 'Aiming wheel'), checked: s.fineAim, disabled: ro, onchange: (e: Event) => update({ fineAim: (e.target as HTMLInputElement).checked }) });
  return h('section.settings', {},
    pickGame ? option(tr('Гра', 'Игра', 'Game'), chipGroup(GAMES.map((g) => ({ value: g, label: gameName(g) })), s.game, (v) => update({ game: v }), ro)) : null,
    option(tr('Перемог у матчі', 'Побед в матче', 'Wins needed'), chipGroup([1, 3, 5, 7].map((k) => ({ value: k, label: String((k + 1) / 2) })), s.bestOf, (v) => update({ bestOf: v }), ro)),
    option(tr('Час на удар', 'Время на удар', 'Shot clock'), chipGroup([0, 20, 30, 60].map((k) => ({ value: k, label: k ? tr(`${k} с`, `${k} с`, `${k} s`) : tr('Без меж', 'Любое', 'Off') })), s.shotClock, (v) => update({ shotClock: v }), ro)),
    option(tr('Лінія прицілу', 'Линия прицела', 'Aiming line'), chipGroup([
      { value: 'full', label: tr('Повна', 'Полная', 'Full') }, { value: 'ghost', label: tr('Середня', 'Средняя', 'Medium') }, { value: 'line', label: tr('Коротка', 'Короткая', 'Short') }, { value: 'off', label: tr('Немає', 'Нет', 'None') },
    ] as const, s.aimGuide, (v) => update({ aimGuide: v }), ro)),
    option(tr('Колесо наведення', 'Колесо наводки', 'Aiming wheel'), h('label.switch.bare', {}, wheel)),
    option(tr('Сукно', 'Сукно', 'Cloth'), swatches(s.tableTheme, (id) => update({ tableTheme: id }), ro)),
    h('details.more', { open: moreOpen, ontoggle: (e: Event) => { moreOpen = (e.currentTarget as HTMLDetailsElement).open; } },
      h('summary', {}, tr('Ще', 'Ещё', 'More'), icon('chevron', 16)),
      option(tr('Гравці', 'Игроки', 'Players'), chipGroup([
        { value: 1, label: tr('1 на 1', '1 на 1', '1 v 1') }, { value: 2, label: tr('2 на 2', '2 на 2', '2 v 2') },
      ], s.teamSize ?? 1, (v) => update({ teamSize: v }), ro)),
      ...(s.game !== 'snooker' ? [] : [
        option(tr('Червоні кулі', 'Красные шары', 'Reds'), chipGroup([15, 10, 6, 3].map((k) => ({ value: k, label: String(k) })), s.reds, (v) => update({ reds: v }), ro)),
        switchRow(tr('Вільна куля', 'Свободный шар', 'Free ball'), tr('Якщо після фолу суперника прямий удар закрито, грати можна будь-яку кулю.', 'Если после фола соперника прямой удар закрыт, играть можно любой шар.', 'If you are snookered after a foul, you may play any ball.'), s.freeBall, (v) => update({ freeBall: v }), ro),
        switchRow(tr('Повторний удар', 'Повторный удар', 'Play again'), tr('Після фолу можна змусити порушника бити знову.', 'После фола можно заставить нарушителя бить снова.', 'After a foul you can make the offender shoot again.'), s.playAgain, (v) => update({ playAgain: v }), ro),
      ]),
      ...MUTATORS.map((m) => switchRow(read(m.name), read(m.text), s.mutators[m.key], (v) => update({ mutators: { ...s.mutators, [m.key]: v } }), ro)),
    ),
  );
}

function option(name: string, control: HTMLElement) {
  return h('div.option', { role: 'group', 'aria-label': name }, h('span', {}, name), control);
}

function swatches(current: string, onPick: (id: string) => void, disabled: boolean) {
  const wrap = h('div.swatches', { role: 'group', 'aria-label': tr('Колір сукна', 'Цвет сукна', 'Cloth colour') });
  for (const t of TABLE_THEMES) {
    wrap.append(h('button.swatch', {
      type: 'button',
      title: read(t.name),
      'aria-label': read(t.name),
      'aria-pressed': String(t.id === current),
      disabled,
      style: `background: radial-gradient(circle at 40% 35%, ${t.clothLight}, ${t.cloth} 70%); box-shadow: inset 0 0 0 4px ${t.rail}, inset 0 0 0 5px ${t.trim}`,
      onclick: () => onPick(t.id),
    }));
  }
  return wrap;
}
