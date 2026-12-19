# Roku ECP (Rock U)

Smart Home Control Center controls the primary game-room TV (**Rock U**, Roku Streaming Stick) through **External Control Protocol (ECP)** on port **8060**. The browser never talks to `:8060` — only the Express API on the Pi does.

Living-room **Power Crystal** stays on Android TV / wireless ADB (`docs/android-tv-adb.md`). Rivendell / Chromecast is demoted and not the preferred video target.

## One-time Roku setup

1. On Rock U: **Settings → System → Advanced system settings → Control by mobile apps**.
2. Set **Network access** to **Enabled** (not Limited).
3. Note the Roku LAN IP (Settings → Network, or router DHCP).
4. Put that host in `config/services.json` under `roku.devices[]` (see below).

### Limited mode

If Control by mobile apps is **Limited**, `device-info` and sometimes `active-app` still work, but `query/apps`, `query/media-player`, `keypress`, and `launch` return **403**. Health → **Roku (Rock U)** will show Limited mode and a hint. Switch to **Enabled** for Up Next launch / remote.

## App configuration

```json
{
  "preferredTv": "rock-u",
  "jellyfin": { "preferredDeviceName": "Rock U" },
  "roku": {
    "enabled": true,
    "devices": [
      {
        "id": "rock-u",
        "name": "Rock U",
        "host": "device.example",
        "port": 8060,
        "enabled": true,
        "haEntityIds": ["media_player.game_room_rock_u"]
      }
    ]
  },
  "homeAssistant": {
    "castTargetEntityId": "media_player.game_room_rock_u",
    "mediaPlayers": ["media_player.game_room_rock_u", "..."]
  }
}
```

- **ECP** = launch, deep-link, remote, active-app / media-player enrichment.
- **HA** `media_player.game_room_rock_u` (HomeKit) = Now Playing identity / mute / power — not the control plane.

## API (auth required)

| Route | Purpose |
|-------|---------|
| `GET /api/roku/devices` | Configured devices + preferred TV |
| `GET /api/roku/devices/:id/status` | Device info + active app + media-player |
| `GET /api/roku/devices/:id/apps` | Installed channels (`/query/apps`) |
| `GET /api/roku/devices/:id/providers` | Hub provider → channel id map |
| `POST /api/roku/devices/:id/launch` | Open app / deep-link title |
| `POST /api/roku/devices/:id/remote` | Keypress (up/down/left/right/select/home/back/playPause/…) |

ECP primitives used: `/query/device-info`, `/query/apps`, `/query/active-app`, `/query/media-player`, `/keypress/<KEY>`, `/launch/<CHANNEL_ID>?contentID=…&mediaType=…`.

## Providers / deep links

`server/roku/rokuProviderRegistry.ts` maps hub keys (Netflix, Prime, Disney+, Max, Hulu, YouTube, Jellyfin, …) to default channel ids. Live `/query/apps` ids win when available. Missing deep-link ids soft-fail to **app open** + Now Playing Identify (same idea as Android TV).

## Media / Up Next UI

- Video targets list **Rock U** first (Roku routes), then Android TV devices, then Jellyfin sessions.
- Remote pad and provider launch call `/api/roku/...` when Rock U is selected; Power Crystal still uses `/api/android-tv/...`.
- Successful launches set an Up Next launch expectation against `media_player.game_room_rock_u`.

## Now Playing

- Rock U is tier-0; Rivendell is demoted.
- When HA app/title attrs are empty, the API enriches from ECP `active-app` / `media-player`.
- Jellyfin sessions named like **Rock U** merge onto `media_player.game_room_rock_u`.

## Health

**Health → Roku (Rock U)** reports ECP reachability, preferred device, and Limited-mode hint. Preferred video pointer is `preferredTv: "rock-u"`.

## Jellyfin silent audio on Roku

Rock U (Streaming Stick 4K) often **plays video with silent audio** when the source is **DTS-HD / TrueHD / DTS** and the Jellyfin Roku app **direct-plays** it. The app reports the file as compatible; the stick/TV/AVR cannot decode that bitstream, so you get picture + silence. This is a known Jellyfin Roku issue — not an ECP / hub bug.

**ECP cannot set Force Transcode per launch.** Jellyfin Roku deep links only accept `contentID` + `MediaType`. The Playback setting must be enabled once on the stick; every hub launch then inherits it.

### Fix (do this once on Rock U)

1. Open the **Jellyfin** channel → **Settings** (gear) → **Playback**.
2. Turn **off** **Always Attempt Direct Play** (if present).
3. Set **Force Transcode** to **Force Transcode (No Remux)** (`forceTranscodeDisableRemux`). That is the setting that matches silent DTS/TrueHD cases.
4. On the **Roku**: **Settings → Audio → Digital output** → **Auto detect** or **Dolby Digital Plus**.
5. Play a known-bad title. Jellyfin Dashboard should show audio as **Transcode**, not Direct Play of `dts` / `truehd`.

### Hub verification

After each Jellyfin launch from Media / Up Next, the API polls `/Sessions` for Rock U. If audio is still Direct Playing DTS/TrueHD, the launch message includes a **forceTranscodeHint** reminding you to enable Force Transcode (No Remux).

### Optional library hygiene

For titles you always watch on Rock U, add a stereo **AAC** (or AC3) audio track beside DTS/TrueHD so direct play stays silent-free without forcing a full video transcode.
