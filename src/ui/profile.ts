// "You" in one place: name, picture, cue and the display and control preferences.

import { setVolume } from '../audio/sound';
import { prefs, savePrefs } from '../prefs';
import { tr } from '../core/i18n';
import { AVATARS } from '../render/themes';
import { h } from './dom';
import { langSwitch } from './langs';
import { icon } from './icons';
import { mountDialog } from './dialog';

export function switchRow(name: string, text: string, value: boolean, onChange: (v: boolean) => void, disabled = false): HTMLElement {
  const input = h('input', { type: 'checkbox', role: 'switch', checked: value, disabled, onchange: (e: Event) => onChange((e.target as HTMLInputElement).checked) });
  return h('label.switch', {}, h('span', {}, h('b', {}, name), h('small', {}, text)), input);
}

/**
 * Open the profile card. With `requireName`, the card won't close until there is a name, and
 * `done` runs afterwards: used before opening or joining a table.
 */
export function openProfile(opts: { requireName?: boolean; title?: string; relang?: () => void; done?: () => void; onChange?: () => void; onCancel?: () => void } = {}) {
  const p = prefs();
  const scrim = h('div.scrim', {});
  const cancel = () => { close(); opts.onCancel?.(); };

  const preview = h('div.avatar.lg', {}, p.profile.avatar);
  const name = h('input.input', { id: 'profile-name', maxlength: 20, value: p.profile.name, placeholder: tr('Як вас звати?', 'Как вас зовут?', 'What is your name?'), autocomplete: 'nickname' }) as HTMLInputElement;
  const err = h('small.field-error', { role: 'alert', hidden: true }, tr('Вкажіть ім’я, щоб друзі знали, з ким грають.', 'Укажите имя, чтобы друзья знали, с кем играют.', 'Enter a name so your friends know who they are playing.'));

  const avatars = h('div.avatar-grid', { role: 'group', 'aria-label': tr('Аватар', 'Аватар', 'Avatar') });
  const paintAvatars = () => {
    avatars.innerHTML = '';
    for (const a of AVATARS) {
      avatars.append(h('button', {
        type: 'button', 'aria-label': a, 'aria-pressed': String(prefs().profile.avatar === a),
        onclick: () => { savePrefs({ profile: { ...prefs().profile, avatar: a } }); preview.textContent = a; paintAvatars(); opts.onChange?.(); },
      }, a));
    }
  };
  paintAvatars();

  const settings = h('div', { style: 'display:grid;gap:8px' },
    switchRow(tr('Звук', 'Звук', 'Sound'), tr('Удари кия, стукіт куль, лузи.', 'Удары кия, стук шаров, лузы.', 'Cue, balls and pockets.'), prefs().sound > 0, (v) => { savePrefs({ sound: v ? 0.8 : 0 }); setVolume(v ? 0.8 : 0); }),
    switchRow(tr('Для лівшів', 'Для левшей', 'Left-handed'), tr('Сила удару праворуч, точне наведення ліворуч.', 'Сила удара справа, точная наводка слева.', 'Power on the right, fine aim on the left.'), prefs().leftHanded, (v) => { savePrefs({ leftHanded: v }); opts.onChange?.(); }),
    switchRow(tr('Цифри на кулях', 'Цифры на шарах', 'Numbers on balls'), tr('Для снукеру: показує вартість кулі, якщо кольори важко розрізнити.', 'Для снукера: показывает стоимость шара, если цвета трудно различить.', 'For snooker: shows what a ball is worth if colours are hard to tell apart.'), prefs().ballLabels, (v) => savePrefs({ ballLabels: v })),
  );

  const panes = { look: h('div', { style: 'display:grid;gap:14px' }, avatars), settings };
  const body = h('div', {}, panes.look);
  const tab = (id: keyof typeof panes, label: string) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': String(id === 'look'),
    onclick: (e: Event) => {
      for (const b of tabs.querySelectorAll('button')) b.setAttribute('aria-selected', 'false');
      (e.currentTarget as HTMLElement).setAttribute('aria-selected', 'true');
      body.replaceChildren(panes[id]);
    },
  }, label);
  const tabs = h('div.tabs', { role: 'tablist' }, tab('look', tr('Аватар', 'Аватар', 'Avatar')), tab('settings', tr('Налаштування', 'Настройки', 'Settings')));

  const save = () => {
    const n = name.value.trim();
    if (!n && opts.requireName) { err.hidden = false; name.focus(); return; }
    savePrefs({ profile: { ...prefs().profile, name: n } });
    opts.onChange?.();
    close();
    opts.done?.();
  };

  scrim.append(h('form.card.panel', { role: 'dialog', 'aria-labelledby': 'profile-title', onsubmit: (e: Event) => { e.preventDefault(); save(); } },
    h('div.card-head', {},
      h('h2', { id: 'profile-title' }, opts.title ?? tr('Ваш профіль', 'Ваш профиль', 'Your profile')),
      h('button.icon-btn', { type: 'button', 'aria-label': tr('Закрити', 'Закрыть', 'Close'), onclick: cancel }, icon('x')),
    ),
    opts.relang ? langSwitch(() => { savePrefs({ profile: { ...prefs().profile, name: name.value.trim() } }); opts.relang!(); }) : null,
    h('div.profile-top', {}, preview, h('label.field', { for: 'profile-name' }, h('span', {}, tr('Ім’я', 'Имя', 'Name')), name)),
    err,
    tabs,
    body,
    h('button.btn.btn-gold.btn-lg.btn-block', { type: 'submit' }, opts.done ? tr('Продовжити', 'Продолжить', 'Continue') : tr('Зберегти', 'Сохранить', 'Save')),
  ));
  const close = mountDialog(scrim, cancel);
  return close;
}

/** The first time someone sits at a table, show them how to play. */
export function maybeShowHowTo(force = false) {
  if (!force && prefs().seenHowTo) return;
  savePrefs({ seenHowTo: true });
  const scrim = h('div.scrim', {});
  scrim.append(h('div.card.panel', { role: 'dialog', 'aria-labelledby': 'howto-title' },
    h('div.card-head', {},
      h('h2', { id: 'howto-title' }, tr('Як грати', 'Как играть', 'How to play')),
      h('button.icon-btn', { type: 'button', 'aria-label': tr('Закрити', 'Закрыть', 'Close'), onclick: () => close() }, icon('x')),
    ),
    h('ol.steps', {},
      h('li', {}, h('span', {}, h('b', {}, tr('Прицільтеся', 'Прицельтесь', 'Aim')), tr(': ведіть пальцем по столу, щоб повернути кий, або торкніться потрібної точки. Для точного наведення є рифлене колесо, його вмикають у правилах столу.', ': ведите пальцем по столу, чтобы повернуть кий, или коснитесь нужной точки. Для точной наводки есть рифлёное колесо, его включают в правилах стола.', ': drag on the table to turn the cue, or tap where you want to aim. For fine aim there is a ridged wheel; turn it on in the table rules.'))),
      h('li', {}, h('span', {}, h('b', {}, tr('Ударте', 'Ударьте', 'Shoot')), tr(': потягніть шкалу сили вниз і відпустіть. Що нижче потягнете, то сильніший удар. Передумали — поверніть палець угору.', ': потяните шкалу силы вниз и отпустите. Чем ниже потянете, тем сильнее удар. Передумали — верните палец вверх.', ': pull the power bar down and let go. The further you pull, the harder the shot. Changed your mind? Slide back up.'))),
      h('li', {}, h('span', {}, h('b', {}, tr('Закрутіть', 'Закрутите', 'Add spin')), tr(': натисніть на білу кулю праворуч і виберіть точку удару. Нижче центру — відтяжка, вище — накат, збоку — бічний гвинт.', ': нажмите на белый шар справа и выберите точку удара. Ниже центра — оттяжка, выше — накат, сбоку — боковой винт.', ': tap the white ball on the right and pick where to strike. Below centre is backspin, above is topspin, either side is sidespin.'))),
      h('li', {}, h('span', {}, h('b', {}, tr('Биток з руки', 'Биток с руки', 'Ball in hand')), tr(': перетягніть биток. Під час розбою в пулі та піраміді — за лінію, після фолу в пулі — будь-куди, у снукері — у сектор D.', ': перетащите биток. При разбое в пуле и пирамиде — за линию, после фола в пуле — куда угодно, в снукере — в сектор D.', ': drag the cue ball. Behind the line for the pool or pyramid break, anywhere after a foul in pool, inside the D in snooker.'))),
    ),
    h('p', {}, tr('Снукер: забийте червону, потім будь-яку кольорову, і так по колу. Коли червоні закінчаться, забивайте кольорові за порядком від жовтої до чорної.', 'Снукер: забейте красный, затем любой цветной, и так по кругу. Когда красные кончатся, забивайте цветные по порядку от жёлтого до чёрного.', 'Snooker: pot a red, then any colour, and repeat. When the reds are gone, pot the colours in order from yellow to black.')),
    h('p', {}, tr('Піраміда: бити можна будь-якою кулею по будь-якій. Торкніться кулі, щоб обрати, якою бити. Зараховується кожна забита куля, перемагає той, хто першим заб’є 8. Не влучили в жодну кулю — одна ваша забита куля повертається на стіл.', 'Пирамида: бить можно любым шаром по любому. Коснитесь шара, чтобы выбрать, каким бить. Засчитывается каждый забитый шар, побеждает тот, кто первым забьёт 8. Не задели ни одного шара — один ваш забитый шар возвращается на стол.', 'Pyramid: strike any ball at any other. Tap a ball to choose the one you strike. Every ball potted counts, and the first to 8 wins. Hit nothing and one of your potted balls goes back on the table.')),
    h('p', {}, tr('Вісімка: перша забита за правилами куля, навіть із розбою, визначає вашу групу: суцільні (1–7) або смугасті (9–15). Забийте всю групу, потім вісімку. Заб’єте її раніше — програєте.', 'Восьмёрка: первый забитый по правилам шар, даже с разбоя, определяет вашу группу: сплошные (1–7) или полосатые (9–15). Забейте всю группу, затем восьмёрку. Забьёте её раньше — проиграете.', '8-ball: the first ball legally potted, even on the break, decides your group: solids (1–7) or stripes (9–15). Pot the whole group, then the 8. Pot it early and you lose.')),
    h('button.btn.btn-gold.btn-lg.btn-block', { type: 'button', onclick: () => close() }, tr('Зрозуміло', 'Понятно', 'Got it')),
  ));
  const close = mountDialog(scrim, () => close());
}
