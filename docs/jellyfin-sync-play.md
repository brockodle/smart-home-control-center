# Jellyfin Sync Play

One-shot multi-device playhead align for Jellyfin clients (e.g. **Rock U** + **Power Crystal**).

## Buttons

1. **Sync play** — select ≥2 distinct Jellyfin sessions, start the title, read live NP playheads (furthest ahead), pause (JF + HA like the NP modal), seek, unpause.
2. **Sync timelines** — same item check → furthest NP timeline → pause → seek → unpause.

**Sequence**

1. Pause every device and **wait until pause is confirmed** (Rock U via ECP `state=pause`, Crystal via HA/JF).
2. Seek devices that can seek.
3. Unpause everyone at the same time.

**Seek transport**

- **Power Crystal** — Jellyfin Session `Seek` plus the **Jellyfin HA** `media_player` (discovered by title/item; not the Android TV cast entity).
- **Rock U** — Session Seek and deep-link relaunch are unsafe (restart from 0 / silent DirectPlay), even when Jellyfin reports `CanSeek`. Sync **never** seeks or relaunches the stick; it reads ECP playhead and seeks everyone else **to Rock U**. Pause/play use HA `media_player.game_room_rock_u` only. If sync fails after pausing, devices are force-unpaused so they are not left stuck.

If Jellyfin clients show `SupportsRemoteControl: false` (WebSocket down), Crystal seek may not land — fix the Jellyfin `/socket` path, then retry.

## API

`POST /api/jellyfin/sync-play`

```json
{
  "mode": "launch_and_align" | "align_only",
  "itemId": "<jellyfin-item-id>",
  "targets": [
    { "sessionId": "…", "label": "Rock U" },
    { "rokuDeviceId": "rock-u", "label": "Rock U" },
    { "androidTvDeviceId": "power-crystal", "label": "Power Crystal" }
  ],
  "autoDetect": true
}
```

Requires `JELLYFIN_API_KEY`. Devices must have Jellyfin open and logged in so they appear under `/Sessions`.

## UI

Sync chrome is gated by `JELLYFIN_SYNC_UI_ENABLED` in `src/lib/jellyfinSyncDevices.ts` (currently **off** — Jellyfin-for-Roku deep-link/seek is too unreliable). Flip that flag to show again; API + helpers stay live.

- Media → Jellyfin sync bar lists **Jellyfin `/Sessions` only** (deduped; Streaming Stick 4K → Rock U). Pause/Seek only works on those clients — open Jellyfin on each TV first.
- Now Playing sheet + full page: **Sync timelines** when two or more distinct sessions share a title.
