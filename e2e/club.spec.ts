import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  // Functional checks use the real WebGL scene at a lower pixel density so CPU-only
  // CI runners can process input/playback in time. CSS viewport and physics stay intact;
  // full-resolution visual QA is performed separately through the browser plugin.
  await page.addInitScript(() => Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: .5 }));
  await page.addInitScript(() => localStorage.setItem('baize.prefs.v1', JSON.stringify({
    profile: { name: 'Alex', avatar: '🦉', cue: 'maple' }, seenHowTo: true, sound: 0, lang: 'ru',
  })));
  await page.goto('/');
});

test('profile traps focus after replacing an avatar and restores its trigger on Escape', async ({ page }) => {
  const trigger = page.getByRole('button', { name: 'Изменить профиль' });
  await trigger.click();
  await page.getByRole('button', { name: '🐼', exact: true }).click();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('dialog').locator(':focus')).toHaveCount(1);
  await expect(page.locator('#app')).toHaveAttribute('inert', '');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

test('invalid invites show an inline error and a pending join can be cancelled', async ({ page }) => {
  await page.getByRole('textbox', { name: 'Код стола или ссылка' }).fill('abc');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('из шести символов');
  await page.getByRole('textbox', { name: 'Код стола или ссылка' }).fill('https://example.com/billiards/#/t/ABC234');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.getByRole('button', { name: 'На главную', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Бильярд', exact: true })).toBeVisible();
  await expect(page).toHaveURL('/');
});

test('pass-and-play can concede and start a rematch on one device', async ({ page }) => {
  test.setTimeout(60_000); // Includes software WebGL initialization and several real input round trips.
  await page.getByRole('button', { name: 'На одном телефоне', exact: true }).click();
  await page.getByRole('region', { name: 'Счёт' }).waitFor();
  await page.getByRole('button', { name: 'Меню', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Сдать партию' }).click();
  await expect(page.getByRole('button', { name: 'Сдать', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Сдать', exact: true }).click();
  await page.getByRole('button', { name: 'Реванш', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Счёт' })).toContainText('Партия 1');
  await expect(page.locator('.score')).toHaveText(['0', '0']);
});

test('switching games releases the previous table graphics', async ({ page }) => {
  const counts = await page.evaluate(async () => {
    const { Renderer3D } = await import('/src/render/renderer3d.ts');
    const { DEFAULT_SETTINGS, tableFor, rack } = await import('/src/core/rules.ts');
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;left:-2000px;width:600px;height:300px';
    document.body.append(canvas);
    const renderer = new Renderer3D(canvas, tableFor(DEFAULT_SETTINGS), 'championship');
    const counts: number[] = [];
    try {
      for (let i = 0; i < 5; i++) {
        const settings = { ...DEFAULT_SETTINGS, game: i % 2 ? 'pool8' : 'snooker' };
        const table = tableFor(settings);
        renderer.setTable(table, 'championship');
        renderer.draw({ balls: rack(settings, table), pots: [], now: performance.now(), cue: null, guide: null, placing: null, labels: false, orient: () => [1, 0, 0, 0, 1, 0, 0, 0, 1], moving: false });
        counts.push(renderer.gl.info.memory.geometries);
      }
      return counts;
    } finally { renderer.dispose(); canvas.remove(); }
  });
  expect(counts[2]).toBe(counts[0]);
  expect(counts[4]).toBe(counts[0]);
});

test('balls take the colours of the current rack, not of an earlier one', async ({ page }) => {
  // The lobby preview is shuffled separately in each browser. If its colours stick, two players
  // see different balls in the same places.
  const same = await page.evaluate(async () => {
    const { Renderer3D } = await import('/src/render/renderer3d.ts');
    const { DEFAULT_SETTINGS, tableFor, rack } = await import('/src/core/rules.ts');
    const settings = { ...DEFAULT_SETTINGS, game: 'pool8' as const };
    const table = tableFor(settings);
    const match = rack(settings, table);
    // Same ids, every number moved along by one.
    const lobby = match.map((b, i) => (i === 0 ? b : { ...b, n: match[(i % 15) + 1].n }));
    const colours = (racks: Array<typeof match>) => {
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'position:fixed;left:-2000px;width:600px;height:300px';
      document.body.append(canvas);
      const r: any = new Renderer3D(canvas, table, 'tournament');
      for (const balls of racks) r.draw({ balls, pots: [], now: performance.now(), cue: null, guide: null, placing: null, labels: false, orient: () => [1, 0, 0, 0, 1, 0, 0, 0, 1], moving: false });
      const ok = racks.at(-1)!.every((b) => r.ballMeshes.get(b.id).material === r.materials.get(b.kind === 'pool' ? `pool:${b.n}` : 'cue:0'));
      r.dispose(); canvas.remove();
      return ok;
    };
    return colours([lobby, match]);
  });
  expect(same).toBe(true);
});

test('the shot clock accounts for time spent replaying the shot', async ({ page }) => {
  await page.evaluate(async () => {
    const { Session } = await import('/src/net/session.ts');
    const { GameView } = await import('/src/ui/game.ts');
    const { DEFAULT_SETTINGS, newMatch, tableFor, resolveShot } = await import('/src/core/rules.ts');
    const { makeWorld, simulate } = await import('/src/core/physics.ts');
    const settings = { ...DEFAULT_SETTINGS, playAgain: false, freeBall: false, shotClock: 20 };
    const match = newMatch(settings, 0);
    match.frame.ballInHand = false;
    const link = { send() {}, close() {}, onMessage: (_msg: unknown) => {}, onClose() {} };
    const session = new Session(link, null, () => {});
    link.onMessage({ t: 'welcome', you: 'alex', room: { code: 'LOCAL', hostId: 'alex', kind: 'local', members: [{ id: 'alex', name: 'Alex', avatar: '🦉', cue: 'maple', connected: true }], seats: ['alex', 'sam', null, null], settings, status: 'playing', rematchVotes: [] }, match });
    const view = new GameView(session, { leave() {} });
    document.querySelector('#app')!.replaceChildren();
    view.mount(document.querySelector('#app')!);
    const params = { dx: 0, dy: -1, power: .08, spinX: 0, spinY: 0 };
    const world = makeWorld(tableFor(settings), match.frame.balls);
    const record = simulate(world, params);
    const result = resolveShot(match, record, world.balls);
    const clockMs = 20000 + world.time * 1000 + 600;
    const sentAt = performance.now();
    (window as any).clockQA = { view, expectedDeadline: sentAt + clockMs };
    link.onMessage({ t: 'shot', seq: match.seq, start: match.frame.balls, params, result, clockMs });
  });
  await page.waitForFunction(() => (window as any).clockQA.view.match.seq === 1 && !(window as any).clockQA.view.anim);
  const error = await page.evaluate(() => Math.abs((window as any).clockQA.view.clockDeadline - (window as any).clockQA.expectedDeadline));
  expect(error).toBeLessThan(200);
});

test('the club remains usable when WebGL is unavailable', async ({ page }) => {
  await page.addInitScript(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return type === 'webgl' || type === 'webgl2' ? null : getContext.apply(this, [type, ...args] as any);
    } as typeof getContext;
  });
  await page.reload();
  await page.getByRole('button', { name: 'Тренировка', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось запустить 3D-стол');
});

for (const [width, height] of [[844, 390], [667, 375], [375, 667], [1440, 900]]) {
  test(`the whole menu fits a ${width}x${height} screen without scrolling`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await expect(page.getByRole('button', { name: 'Создать стол', exact: true })).toBeVisible();
    // Styles catch up one frame after a resize.
    await expect.poll(() => page.locator('.home').evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)).toBe(true);
  });
}

test('rules picked on the front page carry into the game', async ({ page }) => {
  test.setTimeout(60_000);
  await page.getByRole('button', { name: 'Настройки', exact: true }).click();
  await page.getByRole('switch', { name: 'Колесо наводки' }).uncheck();
  await page.getByRole('button', { name: 'Короткая', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Короткая', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Закрыть', exact: true }).click();
  await page.getByRole('button', { name: 'Снукер', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Снукер', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Тренировка', exact: true }).click();
  await expect(page.locator('canvas.table')).toHaveAttribute('aria-label', 'Стол для снукера');
  await expect(page.locator('.wheel')).toBeHidden();
});

test('going online needs a name, playing here does not', async ({ page }) => {
  test.setTimeout(60_000);
  await page.getByRole('textbox', { name: 'Ваше имя' }).fill('');
  await page.getByRole('button', { name: 'Создать стол', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Введите имя');
  await page.getByRole('button', { name: 'Компьютер', exact: true }).click();
  await page.getByRole('button', { name: 'Легко', exact: true }).click();
  await page.getByRole('region', { name: 'Счёт' }).waitFor();
});

test('the landscape lobby keeps its content and start action accessible', async ({ page }) => {
  for (const viewport of [{ width: 844, height: 390 }, { width: 667, height: 375 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(async () => {
      const { buildLobby } = await import('/src/ui/lobby.ts');
      const { Session } = await import('/src/net/session.ts');
      const { HostRoom } = await import('/src/net/host.ts');
      const { DEFAULT_SETTINGS } = await import('/src/core/rules.ts');
      const host = new HostRoom('ABC234', 'alex', 'online', DEFAULT_SETTINGS);
      host.room.members = [{ id: 'alex', name: 'Alex', avatar: '🦉', cue: 'maple', connected: true }];
      host.room.seats = ['alex', null, null, null];
      const session = new Session({ send() {}, close() {}, onMessage() {}, onClose() {} }, host, () => {});
      session.room = host.room; session.you = 'alex';
      const root = document.createElement('div'); root.className = 'game';
      let tab = 'players';
      const render = () => root.replaceChildren(buildLobby(session, { leave() {}, preview() {}, tab, selectTab(next) { tab = next; render(); } }));
      render(); document.querySelector('#app')!.replaceChildren(root);
    });
    const content = await page.locator('.lobby-content').boundingBox();
    const start = await page.locator('.lobby-foot button').boundingBox();
    expect(content!.height).toBeGreaterThan(80);
    expect(start!.y + start!.height).toBeLessThan(viewport.height);
    await page.getByRole('tab', { name: 'Правила стола', exact: true }).click();
    if (viewport.width === 844) await page.getByText('Ещё', { exact: true }).click();
    await page.getByText('Мини-шары', { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByText('Мини-шары', { exact: true })).toBeVisible();
  }
});

test.describe('on a phone', () => {
  test.use({ hasTouch: true });
  for (const [width, height, share] of [[844, 390, .62], [740, 340, .6]]) {
    test(`the table fills a ${width}x${height} screen and touch turns the cue`, async ({ page }) => {
      test.setTimeout(60_000);
      await page.setViewportSize({ width, height });
      await page.evaluate(async () => {
        const { createLocal } = await import('/src/net/session.ts');
        const { GameView } = await import('/src/ui/game.ts');
        const { DEFAULT_SETTINGS } = await import('/src/core/rules.ts');
        const session = createLocal({ name: 'Alex', avatar: '🦉', cue: 'maple' }, { ...DEFAULT_SETTINGS, game: 'pool8', mode: 'practice' });
        const view = new GameView(session, { leave() {} });
        document.querySelector('#app')!.replaceChildren();
        view.mount(document.querySelector('#app')!);
        (window as any).view = view;
      });
      await page.waitForFunction(() => (window as any).view.canShoot());
      const at = (x: number, y: number) => page.evaluate(([x, y]) => (window as any).view.renderer.toScreen(x, y), [x, y]);
      const table = await page.evaluate(() => { const t = (window as any).view.table; return { L: t.L, W: t.W }; });
      const a = await at(0, 0), b = await at(table.L, table.W);
      // The playing surface alone, along the screen's tight side.
      expect(width > height ? Math.abs(b.y - a.y) / height : Math.abs(b.x - a.x) / width).toBeGreaterThan(share);
      for (const rail of ['.power', '.wheel', '.rail .spin']) {
        const box = (await page.locator(rail).boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(height);
      }
      const angle = () => page.evaluate(() => Math.atan2((window as any).view.dy, (window as any).view.dx));
      const cdp = await page.context().newCDPSession(page);
      const touch = (type: string, p?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type: type as any, touchPoints: p ? [p] : [] });
      // A tap points at the spot.
      const spot = await at(table.L * .7, table.W * .2);
      await touch('touchStart', spot); await touch('touchEnd');
      const cue = await page.evaluate(() => (window as any).view.cuePos());
      expect(await angle()).toBeCloseTo(Math.atan2(table.W * .2 - cue.y, table.L * .7 - cue.x), 1);
      // A drag that starts elsewhere turns the cue from where it was instead of jumping to the finger.
      const before = await angle();
      const from = await at(table.L * .6, table.W * .8), to = await at(table.L * .6, table.W * .9);
      await touch('touchStart', from);
      for (let i = 1; i <= 10; i++) await touch('touchMove', { x: from.x + (to.x - from.x) * i / 10, y: from.y + (to.y - from.y) * i / 10 });
      await touch('touchEnd');
      const turned = await angle() - before;
      expect(turned).toBeGreaterThan(.01);
      expect(turned).toBeLessThan(.25);
      // However hard you drag on the table, nothing is struck: that is what the power bar is for.
      expect(await page.evaluate(() => { const v = (window as any).view; return v.canShoot() && v.pull === 0 && !v.strike; })).toBe(true);
      const bar = (await page.locator('.power').boundingBox())!;
      const px = bar.x + bar.width / 2;
      // A tap on the bar, or a pull taken back, does not strike either.
      await touch('touchStart', { x: px, y: bar.y + bar.height * .8 }); await touch('touchEnd');
      await touch('touchStart', { x: px, y: bar.y + 40 }); await touch('touchMove', { x: px, y: bar.y + 160 });
      expect(await page.evaluate(() => (window as any).view.pull)).toBeGreaterThan(.3);
      await touch('touchMove', { x: px, y: bar.y + 40 }); await touch('touchEnd');
      expect(await page.evaluate(() => (window as any).view.canShoot())).toBe(true);
      await touch('touchStart', { x: px, y: bar.y + 40 }); await touch('touchMove', { x: px, y: bar.y + 160 }); await touch('touchEnd');
      await page.waitForFunction(() => !(window as any).view.canShoot());
      // The picture holds perfectly still while the balls fly.
      const views = await page.evaluate(async () => {
        const cam = (window as any).view.renderer.camera, seen = new Set<string>();
        for (let i = 0; i < 40; i++) { await new Promise(requestAnimationFrame); seen.add([...cam.position.toArray(), cam.fov].join()); }
        return seen.size;
      });
      expect(views).toBe(1);
    });
  }

  test('held upright the table still lies sideways and plays; the wheel follows the match rule', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.evaluate(async () => {
      const { createLocal } = await import('/src/net/session.ts');
      const { GameView } = await import('/src/ui/game.ts');
      const { DEFAULT_SETTINGS } = await import('/src/core/rules.ts');
      const { savePrefs } = await import('/src/prefs.ts');
      const settings = { ...DEFAULT_SETTINGS, game: 'pool8' as const, mode: 'practice' as const, fineAim: false };
      savePrefs({ lastSettings: settings });
      const view = new GameView(createLocal({ name: 'Alex', avatar: '🦉', cue: 'maple' }, settings), { leave() {} });
      document.querySelector('#app')!.replaceChildren();
      view.mount(document.querySelector('#app')!);
      (window as any).view = view;
    });
    // An iPhone may send its resize event before it has finished turning: do not depend on it.
    await page.evaluate(() => window.addEventListener('resize', (e) => e.stopImmediatePropagation(), { capture: true }));
    const stretch = () => page.evaluate(() => { const c = document.querySelector<HTMLCanvasElement>('canvas.table')!; return Math.abs(c.width / c.height - c.clientWidth / c.clientHeight); });
    const canvas = () => page.locator('canvas.table').evaluate((c) => [c.clientWidth, c.clientHeight]);
    await page.waitForFunction(() => (window as any).view.canShoot());
    expect(await canvas()).toEqual([700, 390]);

    // A tap on the glass lands on the same spot of the turned table.
    const angle = await page.evaluate(() => {
      const v = (window as any).view, p = v.cuePos(), to = { x: p.x + 300, y: p.y + 250 }, s = v.renderer.toScreen(to.x, to.y);
      return { x: window.innerWidth - s.y, y: s.x, want: Math.atan2(250, 300) };
    });
    await page.mouse.click(angle.x, angle.y);
    expect(await page.evaluate(() => { const v = (window as any).view; return Math.atan2(v.dy, v.dx); })).toBeCloseTo(angle.want, 1);
    // Pulling the cue "down" on the turned table is a swipe to the left on the glass.
    const bar = (await page.locator('.power').boundingBox())!;
    await page.mouse.move(bar.x + bar.width - 20, bar.y + bar.height / 2);
    await page.mouse.down();
    await page.mouse.move(bar.x + bar.width - 20 - 6 - bar.width * 0.36, bar.y + bar.height / 2);
    expect(await page.evaluate(() => (window as any).view.pull)).toBeCloseTo(0.5, 1);
    await page.mouse.move(bar.x + bar.width - 20, bar.y + bar.height / 2);
    await page.mouse.up();

    for (const [width, height] of [[844, 390], [390, 700], [844, 390]]) {
      await page.setViewportSize({ width, height });
      await expect.poll(canvas).toEqual([Math.max(width, height), 390]);
      await expect.poll(stretch).toBeLessThan(0.01);
    }
    await expect(page.locator('.spin').first()).toBeVisible();
    await expect(page.locator('.wheel')).toBeHidden();
  });
});

test('the menu opens in Ukrainian and switches language, which is remembered', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL, locale: 'en-US', viewport: { width: 844, height: 390 } });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Створити стіл', exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'uk');
  await page.getByRole('textbox', { name: 'Ваше ім’я' }).fill('Олена');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Create a table', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Your name' })).toHaveValue('Олена');
  await expect(page.getByRole('button', { name: 'English', exact: true })).toBeFocused();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Create a table', exact: true })).toBeVisible();
  for (const [name, button] of [['Українська', 'Створити стіл'], ['Русский', 'Создать стол']]) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(page.getByRole('button', { name: button, exact: true })).toBeVisible();
    expect(await page.evaluate(() => { const el = document.querySelector('.home')!; return [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]; })).toEqual([0, 0]);
  }
  await page.close();
});

test('a guest opening a link can pick a language before giving a name', async ({ browser, baseURL }) => {
  const page = await browser.newPage({ baseURL });
  await page.goto('/#/t/ABC234');
  const card = page.getByRole('dialog');
  await expect(card).toContainText('Сідайте до столу');
  await card.getByRole('textbox').fill('Sam');
  await card.getByRole('button', { name: 'English', exact: true }).click();
  await expect(card).toContainText('Take a seat');
  await expect(card.getByRole('textbox')).toHaveValue('Sam');
  await expect(page).toHaveURL(/#\/t\/ABC234$/);
  await page.close();
});

test('pyramid is picked in the menu, and a tap chooses the ball to strike', async ({ page }) => {
  test.setTimeout(60_000);
  await page.getByRole('button', { name: 'Пирамида', exact: true }).click();
  await page.getByRole('button', { name: 'На одном телефоне', exact: true }).click();
  await expect(page.locator('canvas.table')).toHaveAttribute('aria-label', 'Стол для пирамиды');
  // A table that is already open, reached directly.
  await page.evaluate(async () => {
    const { createLocal } = await import('/src/net/session.ts');
    const { GameView } = await import('/src/ui/game.ts');
    const { DEFAULT_SETTINGS } = await import('/src/core/rules.ts');
    const session = createLocal({ name: 'Alex', avatar: '🦉', cue: 'maple' }, { ...DEFAULT_SETTINGS, game: 'pyramid', mode: 'practice' });
    const view = new GameView(session, { leave() {} });
    document.querySelector('#app')!.replaceChildren();
    view.mount(document.querySelector('#app')!);
    (window as any).view = view;
  });
  await page.waitForFunction(() => (window as any).view.canShoot());
  await page.evaluate(() => {
    const host = (window as any).view.session.host, m = structuredClone(host.match);
    m.frame.pyramid.broken = true; m.frame.ballInHand = false; m.seq++;
    host.setMatch(m);
  });
  await page.waitForFunction(() => (window as any).view.match.frame.pyramid.broken && (window as any).view.canShoot());
  const at = await page.evaluate(() => {
    const v = (window as any).view, b = v.match.frame.balls[11], p = v.renderer.toScreen(b.x, b.y), c = v.canvas.getBoundingClientRect();
    return { x: p.x + c.left, y: p.y + c.top };
  });
  await page.mouse.click(at.x, at.y);
  expect(await page.evaluate(() => (window as any).view.striker)).toBe(11);
  // Dragging still only turns the cue.
  const before = await page.evaluate(() => (window as any).view.dy);
  await page.mouse.move(at.x - 200, at.y); await page.mouse.down(); await page.mouse.move(at.x - 190, at.y + 60, { steps: 6 }); await page.mouse.up();
  expect(await page.evaluate(() => [(window as any).view.striker, (window as any).view.dy !== undefined])).toEqual([11, true]);
  expect(await page.evaluate(() => (window as any).view.dy)).not.toBe(before);
});

test('the menu offers the way back to the last table, and still fits the screen', async ({ page }) => {
  await page.evaluate(() => {
    localStorage.setItem('baize.table', JSON.stringify({ code: 'ABC234', id: 'me' }));
    localStorage.setItem('baize.table.alive', String(Date.now() - 60_000));
  });
  await page.reload();
  const back = page.getByRole('button', { name: 'Вернуться за стол ABC234', exact: true });
  await expect(back).toBeVisible();
  for (const [width, height] of [[667, 375], [375, 667], [844, 390]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.locator('.home').evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0);
  }
  await page.getByRole('textbox', { name: 'Ваше имя' }).fill('Alex');
  await back.click();
  await expect(page).toHaveURL(/#\/t\/ABC234$/);
  expect(await page.evaluate(() => sessionStorage.getItem('baize.clientId'))).toBe('me');
  // Leaving on purpose before the table answers keeps the offer.
  await page.getByRole('button', { name: 'На главную', exact: true }).click();
  await expect(back).toBeVisible();
});
