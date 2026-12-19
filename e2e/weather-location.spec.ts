import { test, expect } from '@playwright/test';
import { gotoAuthed } from './helpers/auth';

const GEO = { latitude: 34.0522, longitude: -118.2437 };
const MANUAL = { latitude: 40.7128, longitude: -74.006, label: 'Test City, NY' };

test.describe('weather location + cold back', () => {
  test.beforeEach(({}, testInfo) => {
    // Mobile Chromium projects cover device-geo + search; desktop/kiosk viewports vary.
    test.skip(!testInfo.project.name.startsWith('mobile') || testInfo.project.name.includes('firefox'), 'chromium mobile only');
  });

  test('geo session location fires forecast?lat= and shows report', async ({ page }) => {
    // Chromium only exposes geolocation on secure contexts / localhost — LAN IP e2e
    // cannot call GPS. Seed a geo session location (same shape as a successful fix).
    await page.addInitScript((geo) => {
      try {
        sessionStorage.setItem('devDebugWeatherLocationMode', 'roaming');
        sessionStorage.setItem(
          'weatherSessionLocation',
          JSON.stringify({
            source: 'geo',
            latitude: geo.latitude,
            longitude: geo.longitude,
            label: 'Current location',
            updatedAt: Date.now(),
            accuracyM: 20,
          })
        );
      } catch {
        /* ignore */
      }
    }, GEO);

    const forecastWithLat = page.waitForRequest(
      (req) => {
        if (!req.url().includes('/api/weather/forecast')) return false;
        const u = new URL(req.url());
        const lat = u.searchParams.get('lat');
        const lon = u.searchParams.get('lon');
        return (
          lat != null &&
          lon != null &&
          Math.abs(Number(lat) - GEO.latitude) < 0.001 &&
          Math.abs(Number(lon) - GEO.longitude) < 0.001
        );
      },
      { timeout: 45_000 }
    );

    await gotoAuthed(page, './smart/weather');
    await forecastWithLat;
    await expect(page.locator('.weather-tab')).toBeVisible();
    await expect(
      page.locator('.weather-tab').getByText(/°|[0-9]+\s*°|Today|Hourly/i).first()
    ).toBeVisible({ timeout: 45_000 });
  });

  test('manual pick uses searched lat/lon on forecast', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation(GEO);

    await page.route('**/api/weather/geocode?**', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          results: [
            {
              id: 1,
              name: 'Test City',
              latitude: MANUAL.latitude,
              longitude: MANUAL.longitude,
              label: MANUAL.label,
              admin1: 'NY',
              countryCode: 'US',
            },
          ],
        }),
      });
    });

    await gotoAuthed(page, './smart/weather');

    const forecastManual = page.waitForRequest(
      (req) => {
        if (!req.url().includes('/api/weather/forecast')) return false;
        const u = new URL(req.url());
        return (
          Math.abs(Number(u.searchParams.get('lat')) - MANUAL.latitude) < 0.001 &&
          Math.abs(Number(u.searchParams.get('lon')) - MANUAL.longitude) < 0.001
        );
      },
      { timeout: 45_000 }
    );

    const input = page.getByRole('searchbox', { name: /search city/i });
    await input.fill('Test City');
    await page.getByRole('option', { name: MANUAL.label }).click();
    await forecastManual;
  });

  test('cold weather → Back fetches HA entities', async ({ page }) => {
    let entitiesHits = 0;
    await page.route('**/api/ha/entities**', async (route) => {
      entitiesHits += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          entities: [
            {
              entity_id: 'light.e2e_test',
              state: 'on',
              attributes: { friendly_name: 'E2E Test Light' },
            },
          ],
          countsByDomain: { light: { total: 1, unavailable: 0 } },
        }),
      });
    });

    await gotoAuthed(page, './smart/weather');
    await expect(page.locator('.weather-tab__back')).toBeVisible({ timeout: 20_000 });
    // Now Playing (or other shell) may already have hit entities; Back must fetch again for Controls.
    const hitsBeforeBack = entitiesHits;

    await page.locator('.weather-tab__back').click();
    await expect.poll(() => entitiesHits, { timeout: 20_000 }).toBeGreaterThan(hitsBeforeBack);
    await expect(page.getByText(/1 devices|E2E Test Light/i).first()).toBeVisible({
      timeout: 20_000,
    });
  });
});
