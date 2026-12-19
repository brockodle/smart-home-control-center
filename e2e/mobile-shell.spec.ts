import { test, expect } from '@playwright/test';
import { gotoAuthed } from './helpers/auth';

async function box(page: import('@playwright/test').Page, selector: string) {
  const el = page.locator(selector).first();
  await expect(el).toBeVisible();
  const box = await el.boundingBox();
  expect(box, `${selector} should have a layout box`).toBeTruthy();
  return box!;
}

/** Document + body must not grow a horizontal scrollport past the layout viewport. */
async function assertNoHorizontalOverflow(page: import('@playwright/test').Page) {
  const metrics = await page.evaluate(() => {
    const de = document.documentElement;
    const body = document.body;
    return {
      clientWidth: de.clientWidth,
      innerWidth: window.innerWidth,
      scrollWidth: Math.max(de.scrollWidth, body.scrollWidth),
    };
  });
  expect(
    metrics.scrollWidth,
    `scrollWidth ${metrics.scrollWidth} > clientWidth ${metrics.clientWidth}`
  ).toBeLessThanOrEqual(metrics.clientWidth + 1);
}

/** Element's layout box must stay inside the viewport width. */
async function assertWithinViewportWidth(
  page: import('@playwright/test').Page,
  selector: string
) {
  const vw = page.viewportSize()?.width ?? 0;
  expect(vw).toBeGreaterThan(0);
  const b = await box(page, selector);
  expect(b.x, `${selector} left edge`).toBeGreaterThanOrEqual(-1);
  expect(b.x + b.width, `${selector} right edge`).toBeLessThanOrEqual(vw + 1);
}

test.describe('hamburger mobile shell', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(!testInfo.project.name.startsWith('mobile'), 'mobile viewport only');
  });

  test('nav bar stays content-height (not stretched by min-height)', async ({ page }) => {
    await gotoAuthed(page, './network');
    await expect(page.locator('.app--hamburger-nav')).toBeVisible();
    const nav = await box(page, '.app--hamburger-nav .nav-bar');
    expect(nav.height).toBeGreaterThanOrEqual(44);
    expect(nav.height).toBeLessThan(90);
  });

  test('nav bar and document stay within viewport width under long titles', async ({ page }) => {
    await gotoAuthed(page, './');
    await expect(page.locator('.app--hamburger-nav .nav-bar')).toBeVisible();

    const title = page.locator('.nav-bar__title');
    if (await title.count()) {
      await title.evaluate((el) => {
        el.textContent = 'Extremely Long Section Title That Must Ellipsis';
      });
    }
    await page.locator('.header-clock--bar').evaluate((el) => {
      el.textContent = '12:34:56 PM';
    });

    await assertWithinViewportWidth(page, '.app--hamburger-nav .nav-bar');
    await assertNoHorizontalOverflow(page);
  });

  test('hub now-playing mini dock stays within viewport with wide logo', async ({ page }) => {
    await gotoAuthed(page, './');
    await expect(page.locator('.app--hamburger-nav')).toBeVisible();
    await expect(page.locator('.hub-tiles')).toBeVisible({ timeout: 20_000 });

    // Inject a docked mini strip matching production markup so layout is tested
    // even when nothing is actively casting in the e2e environment.
    // Dock must sit outside .hub-tiles (sibling under .hub) — cascade transforms
    // on Reveal children leave identity matrices that break fixed docking on Gecko.
    await page.evaluate(() => {
      const hub = document.querySelector('.hub');
      if (!hub) throw new Error('missing .hub');
      document.querySelectorAll('.hub-tile--now-playing').forEach((n) => n.remove());

      const svg = encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="80"><rect width="640" height="80" fill="%23c9a227"/><text x="12" y="48" fill="%231a1208" font-size="28">Wide Show Title Logo</text></svg>'
      );

      const el = document.createElement('div');
      el.className = 'hub-tile hub-tile--now-playing status-card--appear';
      el.setAttribute('data-theme', 'now-playing');
      el.innerHTML = `
        <button type="button" class="hub-tile__hit">
          <div class="hub-tile__header hub-tile__header--np">
            <div class="hub-tile__art" style="width:32px;height:32px;flex:0 0 auto;background:#333"></div>
            <div class="hub-tile__titles">
              <div class="hub-tile__title">Now Playing</div>
              <div class="hub-tile__status hub-tile__status--ok">Active</div>
            </div>
            <div class="hub-tile__meta hub-tile__meta--np">
              <div class="hub-tile__np-title now-playing-title now-playing-title--logo">
                <img
                  class="now-playing-title__logo"
                  alt="Wide Show Title That Must Not Overflow"
                  width="640"
                  height="80"
                  src="data:image/svg+xml,${svg}"
                />
              </div>
              <span>very-long-device-name.local · tap to open</span>
            </div>
          </div>
        </button>
      `;
      hub.appendChild(el);
    });

    const dock = page.locator('.hub-tile--now-playing');
    await expect(dock).toBeVisible();
    // Wait for appear animation to settle, then require true `none` (not identity matrix).
    await expect
      .poll(async () => dock.evaluate((el) => getComputedStyle(el).transform), { timeout: 3_000 })
      .toBe('none');
    await assertWithinViewportWidth(page, '.hub-tile--now-playing');
    await assertWithinViewportWidth(page, '.app--hamburger-nav .nav-bar');
    await assertNoHorizontalOverflow(page);

    // Firefox Android path: ua class + clip containment must be active on this project.
    if (test.info().project.name === 'mobile-firefox') {
      await expect(page.locator('html.ua-firefox-android')).toHaveCount(1);
      const overflowX = await page.evaluate(() => getComputedStyle(document.documentElement).overflowX);
      expect(overflowX).toBe('clip');
    }

    // Closed hamburger drawer stays non-interactive when shut.
    const closedMenu = await page.locator('.nav--menu').evaluate((el) => getComputedStyle(el).visibility);
    expect(closedMenu).toBe('hidden');
  });

  test('Media Up Next shows toolbar + rail list (not collapsed to 0)', async ({ page }) => {
    await gotoAuthed(page, './media/up-next/tv');
    await expect(page.locator('.app--hamburger-nav')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Up Next' })).toBeVisible();

    const toolbar = await box(page, '.upnext-toolbar');
    expect(toolbar.height).toBeGreaterThan(40);

    const corkboard = await box(page, '.corkboard--split');
    expect(corkboard.height).toBeGreaterThan(120);

    // Prefer a real list row; fall back to the rail itself if the queue is empty.
    const item = page.locator('.upnext-rail__item').first();
    if (await item.count()) {
      await expect(item).toBeVisible();
      const itemBox = await item.boundingBox();
      expect(itemBox?.height ?? 0).toBeGreaterThan(24);
    } else {
      const rail = await box(page, '.upnext-rail');
      expect(rail.height).toBeGreaterThan(80);
      await expect(page.locator('.upnext-toolbar__tabs')).toBeVisible();
    }
  });

  test('Health panel body is not collapsed under the header', async ({ page }) => {
    await gotoAuthed(page, './health');
    await expect(page.locator('.app--hamburger-nav')).toBeVisible();
    const body = await box(page, '.panel__body');
    expect(body.height).toBeGreaterThan(80);
  });

  test('Up Next detail fab docks to the selected row without auto-opening', async ({ page }) => {
    await gotoAuthed(page, './media/up-next/tv');
    const rows = page.locator('.upnext-rail__item');
    await expect(rows.first()).toBeVisible();
    const fab = page.locator('.upnext-detail-fab');
    await expect(fab).toBeVisible();
    await expect(page.locator('.upnext-stage-wrap--open')).toHaveCount(0);

    // Initially docked over the first (selected) row.
    const firstBox = await rows.first().boundingBox();
    const fabBox0 = await fab.boundingBox();
    expect(firstBox && fabBox0).toBeTruthy();
    expect(Math.abs(fabBox0!.y + fabBox0!.height / 2 - (firstBox!.y + firstBox!.height / 2))).toBeLessThan(20);

    const count = await rows.count();
    if (count > 1) {
      await rows.nth(1).locator('.upnext-rail__main').click();
      await expect(page.locator('.upnext-stage-wrap--open')).toHaveCount(0);
      // Selection paints first; fab stays on the previous row until content settles.
      const fabMid = await fab.boundingBox();
      expect(Math.abs(fabMid!.y + fabMid!.height / 2 - (firstBox!.y + firstBox!.height / 2))).toBeLessThan(24);

      // After selection transition + content settle, fab fades onto the new row.
      await expect
        .poll(
          async () => {
            const row = await rows.nth(1).boundingBox();
            const fabBox = await fab.boundingBox();
            if (!row || !fabBox) return 999;
            return Math.abs(fabBox.y + fabBox.height / 2 - (row.y + row.height / 2));
          },
          { timeout: 6_000 }
        )
        .toBeLessThan(20);
    }
  });

  test('Up Next detail overview uses available space (not a 1-line clamp)', async ({ page }) => {
    await gotoAuthed(page, './media/up-next/tv');
    const item = page.locator('.upnext-rail__item .upnext-rail__main').first();
    await expect(item).toBeVisible();
    await item.click();
    await page.locator('.upnext-detail-fab').click();
    await expect(page.locator('.upnext-stage-wrap--open')).toBeVisible();

    // Detail React state paints only after the drawer opens (selection stays snappy).
    const overview = page.locator('.upnext-detail__overview').first();
    await expect(overview).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => (await overview.boundingBox())?.height ?? 0, { timeout: 10_000 })
      .toBeGreaterThan(70);

    const clamp = await overview.evaluate((el) => {
      const style = getComputedStyle(el as HTMLElement & { webkitLineClamp?: string });
      const raw =
        (el as HTMLElement).style.webkitLineClamp ||
        (el as HTMLElement).style.getPropertyValue('line-clamp') ||
        style.getPropertyValue('-webkit-line-clamp') ||
        '0';
      return Number.parseInt(raw, 10) || 0;
    });
    expect(clamp).toBeGreaterThanOrEqual(6);
  });
});

test.describe('kiosk shell', () => {
  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'kiosk', 'kiosk viewport only');
  });

  test('uses drawer nav and keeps Up Next rail in viewport shell', async ({ page }) => {
    await gotoAuthed(page, './media/up-next/tv');
    await expect(page.locator('.app--drawer-nav')).toBeVisible();
    await expect(page.locator('.app--hamburger-nav')).toHaveCount(0);

    const app = await box(page, '.app--drawer-nav');
    // Viewport-locked: app height tracks the short kiosk canvas.
    expect(app.height).toBeGreaterThan(400);
    expect(app.height).toBeLessThanOrEqual(480);

    const layout = await box(page, '.upnext-layout');
    expect(layout.height).toBeGreaterThan(200);

    // Filter tabs + search share one compact toolbar row on kiosk.
    const toolbar = page.locator('.upnext-toolbar');
    await expect(toolbar).toBeVisible();
    const direction = await toolbar.evaluate((el) => getComputedStyle(el).flexDirection);
    expect(direction).toBe('row');
  });

  test('hub omits now-playing tile — micro drawer peek owns that chrome', async ({ page }) => {
    await gotoAuthed(page, './');
    await expect(page.locator('.app--drawer-nav')).toBeVisible();
    await expect(page.locator('.hub-tiles')).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.hub > .hub-tile--now-playing')).toHaveCount(0);
  });

  test('Up Next selection keeps rail active while stage masks with loader', async ({ page }) => {
    await gotoAuthed(page, './media/up-next/tv');
    const rows = page.locator('.upnext-rail__item');
    await expect(rows.first()).toBeVisible({ timeout: 20_000 });
    const count = await rows.count();
    test.skip(count < 2, 'need at least two queue items');

    await rows.nth(1).locator('.upnext-rail__main').click();
    await expect(rows.nth(1)).toHaveClass(/upnext-rail__item--active/);

    // During gate/fetch the visible stage may show an overlay loader.
    await expect
      .poll(
        async () => {
          const loader = page.locator('.upnext-stage .loader--overlay');
          const detail = page.locator('.upnext-detail');
          if (await loader.count()) return 'loader';
          if (await detail.count()) return 'detail';
          return 'empty';
        },
        { timeout: 8_000 }
      )
      .not.toBe('empty');

    await expect(page.locator('.upnext-detail')).toBeVisible({ timeout: 15_000 });
  });

  test('Cameras rail selection does not blank the stage mid-tap', async ({ page }) => {
    await gotoAuthed(page, './smart/cameras');
    const items = page.locator('.cam-rail__item');
    await expect(items.first()).toBeVisible({ timeout: 20_000 });
    const count = await items.count();
    if (count < 2) {
      test.skip(true, 'need at least two cameras');
      return;
    }

    await items.nth(1).click();
    await expect(items.nth(1)).toHaveClass(/cam-rail__item--active/);
    // Stage frame stays laid out (loader overlay and/or prior live view).
    const frame = await box(page, '.cam-stage__frame');
    expect(frame.height).toBeGreaterThan(80);
  });

  test('Panel header stays compact and Cameras rail is visible', async ({ page }) => {
    await gotoAuthed(page, './smart/cameras');
    await expect(page.locator('.app--drawer-nav')).toBeVisible();
    const header = await box(page, '.panel__header');
    expect(header.height).toBeGreaterThan(28);
    expect(header.height).toBeLessThan(72);
    const rail = await box(page, '.cam-rail');
    expect(rail.height).toBeGreaterThan(80);
    await expect(page.locator('.panel--flush-body')).toBeVisible();
  });

  test('Photos album strip uses chrome toolbar', async ({ page }) => {
    await gotoAuthed(page, './photos');
    await expect(page.locator('.app--drawer-nav')).toBeVisible();
    await expect(page.locator('.photos-toolbar.chrome-toolbar')).toBeVisible({ timeout: 20_000 });
    const tabs = await box(page, '.photos-toolbar__tabs');
    expect(tabs.height).toBeGreaterThan(28);
  });
});
