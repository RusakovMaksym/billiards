// "You" in one place: name, picture, cue and the display and control preferences.

import { setVolume } from '../audio/sound';
import { prefs, savePrefs } from '../prefs';
import { AVATARS } from '../render/themes';
import { h } from './dom';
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
export function openProfile(opts: { requireName?: boolean; title?: string; done?: () => void; onChange?: () => void; onCancel?: () => void } = {}) {
  const p = prefs();
  const scrim = h('div.scrim', {});
  const cancel = () => { close(); opts.onCancel?.(); };

  const preview = h('div.avatar.lg', {}, p.profile.avatar);
  const name = h('input.input', { id: 'profile-name', maxlength: 20, value: p.profile.name, placeholder: 'Как вас зовут?', autocomplete: 'nickname' }) as HTMLInputElement;
  const err = h('small.field-error', { role: 'alert', hidden: true }, 'Укажите имя, чтобы друзья знали, с кем играют.');

  const avatars = h('div.avatar-grid', { role: 'group', 'aria-label': 'Аватар' });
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
    switchRow('Звук', 'Удары кия, стук шаров, лузы.', prefs().sound > 0, (v) => { savePrefs({ sound: v ? 0.8 : 0 }); setVolume(v ? 0.8 : 0); }),
    switchRow('Для левшей', 'Сила удара справа, точная наводка слева.', prefs().leftHanded, (v) => { savePrefs({ leftHanded: v }); opts.onChange?.(); }),
    switchRow('Цифры на шарах', 'Для снукера: показывает стоимость шара, если цвета трудно различить.', prefs().ballLabels, (v) => savePrefs({ ballLabels: v })),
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
  const tabs = h('div.tabs', { role: 'tablist' }, tab('look', 'Аватар'), tab('settings', 'Настройки'));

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
      h('h2', { id: 'profile-title' }, opts.title ?? 'Ваш профиль'),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Закрыть', onclick: cancel }, icon('x')),
    ),
    h('div.profile-top', {}, preview, h('label.field', { for: 'profile-name' }, h('span', {}, 'Имя'), name)),
    err,
    tabs,
    body,
    h('button.btn.btn-gold.btn-lg.btn-block', { type: 'submit' }, opts.done ? 'Продолжить' : 'Сохранить'),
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
      h('h2', { id: 'howto-title' }, 'Как играть'),
      h('button.icon-btn', { type: 'button', 'aria-label': 'Закрыть', onclick: () => close() }, icon('x')),
    ),
    h('ol.steps', {},
      h('li', {}, h('span', {}, h('b', {}, 'Прицельтесь'), ': ведите пальцем по столу, чтобы повернуть кий, или коснитесь нужной точки. Для точной наводки есть рифлёное колесо, его включают в правилах стола.')),
      h('li', {}, h('span', {}, h('b', {}, 'Ударьте'), ': потяните шкалу силы вниз и отпустите. Чем ниже потянете, тем сильнее удар. Передумали — верните палец вверх.')),
      h('li', {}, h('span', {}, h('b', {}, 'Закрутите'), ': нажмите на белый шар справа и выберите точку удара. Ниже центра — оттяжка, выше — накат, сбоку — боковой винт.')),
      h('li', {}, h('span', {}, h('b', {}, 'Биток с руки'), ': перетащите биток. При разбое в пуле — за линию, после фола в пуле — куда угодно, в снукере — в сектор D.')),
    ),
    h('p', {}, 'Снукер: забейте красный, затем любой цветной, и так по кругу. Когда красные кончатся, забивайте цветные по порядку от жёлтого до чёрного.'),
    h('p', {}, 'Восьмёрка: первый забитый по правилам шар, даже с разбоя, определяет вашу группу: сплошные (1–7) или полосатые (9–15). Забейте всю группу, затем восьмёрку. Забьёте её раньше — проиграете.'),
    h('button.btn.btn-gold.btn-lg.btn-block', { type: 'button', onclick: () => close() }, 'Понятно'),
  ));
  const close = mountDialog(scrim, () => close());
}
