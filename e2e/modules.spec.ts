import { test, expect } from '@playwright/test';
import { spawn } from 'node:child_process';
import { gotoAuthed } from './helpers/auth';

test.describe('configured modules stay visible', () => {
  test('hub shows the modules that are set in env', async ({ page, request }) => {
    const config = await request.get('http://127.0.0.1:3000/api/health/config');
    expect(config.ok()).toBeTruthy();
    const body = await config.json();
    const modules = body.modules || {};

    await gotoAuthed(page, './');
    await expect(page.locator('.hub-tiles')).toBeVisible({ timeout: 20_000 });

    if (modules.homeAssistant) {
      await expect(page.getByRole('button', { name: 'Smart Home' }).first()).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: 'Smart Home' })).toHaveCount(0);
    }
    if (modules.immich) {
      await expect(page.locator('.hub-tile[data-theme="photos"]')).toBeVisible();
    } else {
      await expect(page.locator('.hub-tile[data-theme="photos"]')).toHaveCount(0);
    }
    await expect(page.locator('.hub-tile[data-theme="media"]')).toBeVisible();
    await expect(page.locator('.hub-tile[data-theme="network"]')).toBeVisible();
    if (modules.cinema) {
      await expect(page.locator('.hub-tile[data-theme="cinema"]')).toBeVisible();
    } else {
      await expect(page.locator('.hub-tile[data-theme="cinema"]')).toHaveCount(0);
    }
  });
});

test.describe('missing env hides modules', () => {
  test('health config reports modules off when env is empty', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'kiosk', 'run once');
    const port = 3017;
    const child = spawn(
      'npx',
      ['tsx', 'server/index.ts'],
      {
        cwd: process.cwd(),
        env: {
          ...process.env,
          DOTENV_CONFIG_PATH: '/dev/null',
          PORT: String(port),
          HA_URL: '',
          HA_TOKEN: '',
          JELLYFIN_URL: '',
          JELLYFIN_API_KEY: '',
          IMMICH_URL: '',
          IMMICH_API_KEY: '',
          CINEMA_URL: '',
          AUDIOBOOKSHELF_URL: '',
          AUDIOBOOKSHELF_API_KEY: '',
          DECO_URL: '',
          DECO_PASSWORD: '',
          JWT_SECRET: 'e2e-modules-off',
          AUTH_API_URL: '',
        },
        stdio: 'ignore',
      }
    );

    try {
      let body: { modules?: Record<string, boolean> } | null = null;
      for (let i = 0; i < 40; i += 1) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}/api/health/config`);
          if (res.ok) {
            body = await res.json();
            break;
          }
        } catch {
          // server still starting
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      expect(body?.modules).toBeTruthy();
      expect(body?.modules?.homeAssistant).toBeFalsy();
      expect(body?.modules?.jellyfin).toBeFalsy();
      expect(body?.modules?.immich).toBeFalsy();
      expect(body?.modules?.cinema).toBeFalsy();
      expect(body?.modules?.audiobookshelf).toBeFalsy();
      expect(body?.modules?.deco).toBeFalsy();
    } finally {
      child.kill('SIGTERM');
    }
  });
});
