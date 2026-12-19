# Smart Home Control Center

Smart Home Control Center is a self-hosted web hub for a home server. Optional modules appear only after you set the matching env keys. Weather, Settings, and other local pages work without those servers.

This public copy uses example config and empty data. The live kiosk path `/picontrol` is kept so a reverse proxy can stay compatible.

## What you need installed

- Git
- Node.js 20 or newer

## Folder map

- `src/` — web app
- `server/` — Express API
- `auth-service/` — login service
- `config/services.example.json` — optional device catalog

## First run

1. Clone this repository.

```bash
git clone https://github.com/brockodle/smart-home-control-center.git
cd smart-home-control-center
```

2. Copy the example env and device catalog.

```bash
cp .env.example .env
cp config/services.example.json config/services.json
cp auth-service/.env.example auth-service/.env
```

3. Fill only the required keys.

In `.env`:

- `JWT_SECRET` — a long random string
- `AUTH_API_URL=http://127.0.0.1:3010`

In `auth-service/.env`:

- the same `JWT_SECRET`
- `SEED_USERS=operator`

Leave Home Assistant, Immich, Jellyfin, Audiobookshelf, Home Cinema, and Deco keys empty until you run those services.

4. Start auth, then the app. Do not pull from any existing kiosk.

```bash
cd auth-service
npm install
npm start
```

In a second terminal:

```bash
npm install
DEV_PULL=0 npm run dev
```

5. Open `http://127.0.0.1:5173/picontrol/`.

## How to check that it worked

```bash
curl -s http://127.0.0.1:3000/api/health/config
```

`modules` should list each optional service as `false` until its env is set. The Hub should still show Media and Settings.

## Optional modules

A module stays hidden until its env is actually set. Restart the app after editing `.env`.

- Home Assistant: `HA_URL` and `HA_TOKEN` — shows Smart Home
- Immich: `IMMICH_URL` and `IMMICH_API_KEY` — shows Photos
- Jellyfin: `JELLYFIN_URL` and `JELLYFIN_API_KEY` — shows the Jellyfin tab
- Audiobookshelf: `AUDIOBOOKSHELF_URL` and `AUDIOBOOKSHELF_API_KEY` — shows Audiobooks
- Home Cinema: `CINEMA_URL` — shows the Home Cinema tile
- Deco: `DECO_URL` and `DECO_PASSWORD` — shows mesh reboot controls
- Roku / Android TV: add devices in `config/services.json`
- IGDB: `IGDB_CLIENT_ID` and `IGDB_CLIENT_SECRET` — Gamebase enrichment

## Common problems

- `npm run dev` tries to SSH to a kiosk: start with `DEV_PULL=0`.
- Login returns `auth_not_configured`: auth is not running, or `AUTH_API_URL` / `JWT_SECRET` do not match.
- A module is missing: both the URL and the token/key must be set. Empty values keep it hidden.
- Direct URL for a hidden page jumps back to Hub: that is expected.

## Optional later steps

Kiosk install and reverse proxy are optional. Use placeholder hosts such as `USER@HOST` if you adapt the deploy scripts. Do not copy a live household `.env`.

## Where to go next

- `.env.example` — every supported key
- `docs/` — device notes that do not depend on a private homelab
