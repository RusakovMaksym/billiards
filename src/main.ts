import './styles.css';
import './playroom.css';
import { normalizeCode } from './net/protocol';
import { createLocal, createOnline, joinRoom, type SavedTable, type Session } from './net/session';
import { tr } from './core/i18n';
import { prefs, profileForWire } from './prefs';
import { GameView } from './ui/game';
import { renderHome } from './ui/club';
import { h } from './ui/dom';
import { applyLang } from './ui/langs';
import { openProfile } from './ui/profile';
import { closeDialogs } from './ui/dialog';

const app = document.getElementById('app')!;
let teardown: (() => void) | null = null;
let navigation = 0;

function clear() {
  navigation++;
  closeDialogs();
  teardown?.();
  teardown = null;
  app.innerHTML = '';
}

/** Routes live in the hash (#/t/CODE), so the game works from any folder on a static host. */
const urlFor = (path: string) => location.pathname + (path === '/' ? '' : `#${path}`);

function go(path: string) {
  if (location.hash !== (path === '/' ? '' : `#${path}`)) history.pushState(null, '', urlFor(path));
  route();
}

function home(notice?: string) {
  clear();
  if (location.hash) history.replaceState(null, '', urlFor('/'));
  teardown = renderHome(app, {
    redraw: () => home(),
    host: () => void hostTable(),
    join: (code) => go(`/t/${code}`),
    practice: () => play(createLocal(profileForWire(), { ...prefs().lastSettings, mode: 'practice', teamSize: 1 })),
    bot: (level) => play(createLocal(profileForWire(), { ...prefs().lastSettings, mode: 'match', teamSize: 1 }, undefined, level)),
    passAndPlay: (second) => play(createLocal(profileForWire(), { ...prefs().lastSettings, mode: 'match', teamSize: 1 }, { ...second, cue: 'ebony' })),
  }, notice);
}

function play(session: Session, code?: string) {
  clear();
  let view: GameView;
  try { view = new GameView(session, {
    leave: () => {
      if (session.isHost) {
        try { sessionStorage.removeItem('baize.hosting'); } catch { /* storage blocked */ }
      }
      go('/');
    },
    reconnect: code ? () => { session.leave(); void joinTable(code); } : undefined,
  }); } catch {
    session.leave();
    home(tr('Не вдалося запустити 3D-стіл. Увімкніть апаратне прискорення або відкрийте гру в іншому браузері.', 'Не удалось запустить 3D-стол. Включите аппаратное ускорение или откройте игру в другом браузере.', 'The 3D table could not start. Turn on hardware acceleration or open the game in another browser.'));
    return;
  }
  view.mount(app);
  teardown = () => {
    view.destroy();
    session.leave();
    if (session.isHost && session.room?.kind === 'online') {
      try { sessionStorage.removeItem('baize.hosting'); } catch { /* storage blocked */ }
    }
  };
}

function connecting(text: string) {
  clear();
  const controller = new AbortController();
  teardown = () => controller.abort();
  const el = h('div.connect', {}, h('div.card.panel', { role: 'status', style: 'justify-items:center;text-align:center' }, h('div.spinner'), h('h2', {}, text), h('p', {}, tr('Підключаємося до столу.', 'Подключаемся к столу.', 'Connecting to the table.')), h('button.btn.btn-ghost', { type: 'button', onclick: () => go('/') }, tr('На головну', 'На главную', 'Main menu'))));
  app.append(el);
  return { id: navigation, signal: controller.signal };
}

async function hostTable(saved?: SavedTable) {
  const attempt = connecting(saved ? tr('Повертаємо ваш стіл…', 'Возвращаем ваш стол…', 'Bringing your table back…') : tr('Відкриваємо стіл…', 'Открываем стол…', 'Opening a table…'));
  try {
    const settings = { ...(saved?.room.settings ?? prefs().lastSettings), mode: 'match' as const };
    const s = await createOnline(profileForWire(), settings, saved, attempt.signal);
    if (attempt.id !== navigation) { s.leave(); return; }
    history.replaceState(null, '', urlFor(`/t/${s.host!.room.code}`));
    play(s);
  } catch {
    if (attempt.id !== navigation) return;
    try { sessionStorage.removeItem('baize.hosting'); } catch { /* storage blocked */ }
    home(tr('Не вдалося відкрити стіл. Перевірте інтернет і спробуйте знову.', 'Не удалось открыть стол. Проверьте интернет и попробуйте снова.', 'Could not open a table. Check your internet and try again.'));
  }
}

async function joinTable(code: string) {
  const attempt = connecting(tr(`Шукаємо стіл ${code}…`, `Ищем стол ${code}…`, `Looking for table ${code}…`));
  try {
    const s = await joinRoom(code, profileForWire(), attempt.signal);
    if (attempt.id !== navigation) { s.leave(); return; }
    play(s, code);
  } catch (e) {
    if (attempt.id !== navigation) return;
    const msg = (e as Error).message === 'not-found'
      ? tr(`Стіл із кодом ${code} не знайдено. Перевірте код або попросіть друга надіслати посилання ще раз.`, `Стол с кодом ${code} не найден. Проверьте код или попросите друга прислать ссылку ещё раз.`, `No table with the code ${code}. Check the code or ask your friend to send the link again.`)
      : tr(`Не вдалося підключитися до столу ${code}. Перевірте інтернет і спробуйте знову.`, `Не удалось подключиться к столу ${code}. Проверьте интернет и попробуйте снова.`, `Could not connect to table ${code}. Check your internet and try again.`);
    home(msg);
  }
}

function askName(then: () => void) {
  const path = location.hash.slice(1);
  home();
  history.replaceState(null, '', urlFor(path));
  openProfile({ requireName: true, title: tr('Сідайте до столу', 'Присаживайтесь', 'Take a seat'), relang: () => askName(then), done: then, onCancel: () => go('/') });
}

function route() {
  const m = location.hash.match(/^#\/t\/([A-Za-z0-9]{6})\/?$/);
  if (!m) return home();
  const code = normalizeCode(m[1]);
  let saved: SavedTable | null = null;
  try {
    const raw = sessionStorage.getItem('baize.hosting');
    if (raw) saved = JSON.parse(raw) as SavedTable;
  } catch { /* storage blocked */ }
  if (saved && saved.code === code) return void hostTable(saved);
  if (!prefs().profile.name.trim()) return askName(() => void joinTable(code));
  void joinTable(code);
}

applyLang();
window.addEventListener('popstate', route);
route();
