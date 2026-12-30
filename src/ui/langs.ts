// The language switch. It sits on the front door and on the card a guest sees after opening a link.

import { lang, LANGS, setLang, tr } from '../core/i18n';
import { prefs, savePrefs } from '../prefs';
import { h } from './dom';

/** Make the page itself (title, screen readers, hyphenation) follow the saved language. */
export function applyLang() {
  setLang(prefs().lang);
  document.documentElement.lang = lang();
  document.title = tr('Більярд з друзями', 'Бильярд с друзьями', 'Billiards with friends');
}

export function langSwitch(redraw: () => void): HTMLElement {
  return h('div.langs', { role: 'group', 'aria-label': tr('Мова', 'Язык', 'Language') }, ...LANGS.map((l) =>
    h('button', {
      type: 'button', lang: l.id, 'aria-label': l.name, 'aria-pressed': String(l.id === lang()),
      onclick: () => {
        savePrefs({ lang: l.id });
        applyLang();
        redraw();
        document.querySelector<HTMLElement>('body > .scrim .langs [lang][aria-pressed="true"], #app:not([inert]) .langs [lang][aria-pressed="true"]')?.focus();
      },
    }, l.short)));
}
