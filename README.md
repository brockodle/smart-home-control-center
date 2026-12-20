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

2. Generate the private env files. This writes gitignored local files and fills random secrets.

```bash
npm run setup
```

That creates `.env`, `auth-service/.env`, `docker/stack.env`, and `config/services.json`. Each env file lists `SEED_USERS`, the default OTP login username (`operator`). Do not commit those files. The public templates keep secret fields empty. Setup also installs a local pre-commit check that rejects those private files.

Leave Home Assistant, Immich, Jellyfin, Audiobookshelf, Home Cinema, and Deco keys empty until you run those services.

3. Start auth, then the app. Do not pull from any existing kiosk.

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

4. Open `http://127.0.0.1:5173/picontrol/`. Sign in as the `SEED_USERS` value from `.env`. The setup command prints that username and the local enroll URL.

## Docker

Docker Compose can run the hub, the auth service, and the optional backends in one stack.

```bash
npm run setup
docker compose up -d
```

`docker compose` reads the generated project `.env`. `bash scripts/docker-up.sh` does the same setup, then builds and starts the stack:



- Hub — `http://127.0.0.1:3080/picontrol/`
- Auth enroll — printed by the script (`http://127.0.0.1:3010/enroll?token=…`)
- Jellyfin — `http://127.0.0.1:8096/`
- Audiobookshelf — `http://127.0.0.1:13378/`
- Audible Sync — `http://127.0.0.1:13379/`
- Home Assistant — `http://127.0.0.1:8123/`

Immich stays off, and Photos stays hidden, until you opt in:

```bash
# in .env
COMPOSE_PROFILES=media,photos,ha
IMMICH_URL=http://immich-server:2283
IMMICH_API_KEY=your-immich-key
```

Then run `npm run setup` and `docker compose up -d`.

Finish each backend’s own setup wizard, then put its API key in `.env` and `docker/stack.env` and recreate the hub:

```bash
bash scripts/docker-compose.sh up -d app
```

Stop the stack with `npm run docker:down`. Logs: `npm run docker:logs`.

Home Cinema, Deco, Forest Cam, Roku, and Android TV stay outside Compose. Point `CINEMA_URL`, `DECO_URL`, and the device catalog at those hosts when you have them.

To start only the hub and auth, set `COMPOSE_PROFILES=` in `.env`. Use `media`, `photos`, and/or `ha` to choose optional groups. Photos stays hidden until `IMMICH_URL` and `IMMICH_API_KEY` are both set.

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

- `.env.example` — every supported key, with empty secrets
- `npm run setup` — generate private local env files
- `npm run check:secrets` — confirm private env files are not tracked
- `docs/` — device notes that do not depend on a private homelab
