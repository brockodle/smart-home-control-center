# Android / Google TV wireless ADB

Smart Home Control Center launches streaming apps on the Game Room TV through **wireless ADB** from the Express API on the Raspberry Pi. The browser never talks to ADB.

## Pair from Health (recommended)

On a **Pi LAN browser** (not the public `/picontrol` URL), open **Health → Android TV**:

1. Select Rivendell or Power Crystal.
2. Tap **Pair / Wi-Fi debug…** to open the wizard.
3. **Connect** — confirm connect IP/port (Syno mDNS + prior Test Connection usually fill these). Save & test.
4. On the TV open **Wireless debugging → Pair device with pairing code**.
5. **Pairing discover** — wait until pairing IP/port appear (Syno watcher). Use **Advanced** only if you must type them.
6. **Code** — enter the on-TV digits (4–8).
7. **Pair & verify** — runs `adb pair` on the Pi, then Test Connection (pins to `5555` when possible).

Settings (including the pairing code) are stored only on the Pi under `DATA_DIR/android-tv-wifi-debug.json` with mode `0600`. The pairing code is never returned to the browser after save. Public / NAS instances cannot edit or pair (`wifiDebugEditable: false`).

### nas-host mDNS watcher (automatic connect/pairing ports)

Always-on discovery runs on **nas-host** (Ubuntu host `nas.example`, SSH `homelab` / `syno`) as a **native** user systemd unit — not inside Docker. It only polls `adb mdns services` and POSTs to the Pi; it never pairs or connects.

One-time on nas-host:

```bash
sudo apt update && sudo apt install -y adb curl
# Deploy/sync touchscreen-home so scripts/ exist under ~/touchscreen-home
mkdir -p ~/touchscreen-home-data
cp ~/touchscreen-home/scripts/android-tv-mdns-watch.env.example \
  ~/touchscreen-home-data/android-tv-mdns-watch.env
chmod 600 ~/touchscreen-home-data/android-tv-mdns-watch.env
# Edit: PI_API_BASE=http://kiosk.example:3000 and DATA_SYNC_SECRET=… (same as Pi)
mkdir -p ~/.config/systemd/user
cp ~/touchscreen-home/scripts/systemd/android-tv-mdns-watch.service \
  ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now android-tv-mdns-watch.service
journalctl --user -u android-tv-mdns-watch -f
```

Ingest API (Pi): `POST /api/internal/android-tv/wifi-debug-mdns` with `Authorization: Bearer $DATA_SYNC_SECRET`. Body may include `deviceId`, `connect`, and/or `pairing` (`host`, `port`, `mdnsName`). **Never** sends a pairing code.

Keep `ANDROID_TV_ADB_ENABLED=false` on the NAS touchscreen-home instance.

## One-time TV setup (CLI alternative)

1. Open Google TV / Android TV **Settings**.
2. Go to **System → About**.
3. Select the **Android TV OS build** repeatedly until **Developer options** unlocks.
4. Go to **System → Developer options → Wireless debugging**.
5. Enable **Wireless debugging**.
6. Choose **Pair device with pairing code**.
7. On the Raspberry Pi (as the same user that runs the API, usually `operator`):

```bash
adb pair <TV_IP>:<PAIRING_PORT>
```

8. Enter the pairing code shown on the TV.
9. Return to the Wireless debugging screen.
10. Note the **separate connection address and port** (not the pairing port).
11. Connect:

```bash
adb connect <TV_IP>:<CONNECTION_PORT>
```

12. Verify:

```bash
adb devices -l
```

You should see `<TV_IP>:<CONNECTION_PORT>  device`.

### Important

- Pairing port and connection port are often different.
- Wireless debugging’s TLS **connection port changes** after reboot / toggling the setting — that is normal Android behavior; you cannot permanently lock the TLS port.
- After a successful connect, Smart Home Control Center runs `adb tcpip 5555` and switches to the **fixed legacy port `5555`** on the same IP until the TV reboots. The connect port is saved in the Wi-Fi debug overlay (and mirrored into `config/services.json` when writable).
- On disconnect, connect also tries **mDNS discovery** (`adb mdns services` → `_adb-tls-connect._tcp`) for the TV’s IP so you usually do not need to copy the port by hand.
- The Syno watcher additionally publishes `_adb-tls-pairing._tcp` sightings into the overlay while the TV pairing sheet is open.
- If the TV’s **DHCP IP changes**, the API rediscovers the box via mDNS (preferring a remembered mDNS instance name), updates the Wi-Fi debug overlay host/port, and continues. You should not need to paste a new IP in Health after every lease change. A DHCP reservation still helps keep the LAN tidy.
- Keep **Wireless debugging** enabled on the TV. After a full TV reboot you may need it on again before the first reconnect (then we re-pin to `5555`).
- Pair only on the trusted LAN. Do **not** store pairing codes in `.env`.
- ADB keys live in `~/.android/` for the Pi user. The API runs as that user via `systemctl --user` (`HOME` / `%h`).

## Stable IP + port (recommended)

1. Pair once (Health wizard or CLI steps above).
2. Leave Wireless debugging **on**.
3. Use Health → **Test Connection** (or any Up Next launch). The API will:
   - connect via the configured / discovered TLS port
   - pin the TV to `192.168.x.x:5555`
   - save the connect port into the Wi-Fi debug overlay
4. Until the next TV reboot, use `adb connect <TV_IP>:5555`.

If 5555 stops working after a reboot: turn Wireless debugging back on, update connect port in Health if needed, tap **Test Connection** again (mDNS + re-pin).

## Install Platform Tools on the Pi

```bash
sudo apt update
sudo apt install -y adb
adb version
```

Or install Google Platform Tools and ensure `adb` is on `PATH` for the service user.

## App configuration

In `config/services.json` (device catalog — ids/names; host/port can be overridden by Health):

```json
"preferredTv": "game-room-tv",
"androidTv": {
  "enabled": true,
  "devices": [
    {
      "id": "game-room-tv",
      "name": "Game Room TV",
      "host": "device.example",
      "port": 5555,
      "enabled": true
    }
  ]
}
```

Backend `.env` (Pi):

```env
ANDROID_TV_ADB_EXECUTABLE=adb
ANDROID_TV_ADB_TIMEOUT_MS=10000
ANDROID_TV_ADB_ENABLED=true
DATA_SYNC_SECRET=…   # also used by Syno mDNS watcher Bearer auth
```

NAS `.env` should keep `ANDROID_TV_ADB_ENABLED=false` so public browsers cannot drive ADB.

For the primary game-room **Roku (Rock U)** path, see [`docs/roku.md`](roku.md).

## Manual checks

```bash
adb devices -l
adb -s <HOST>:<PORT> shell pm list packages
adb -s <HOST>:<PORT> shell monkey -p com.netflix.ninja -c android.intent.category.LEANBACK_LAUNCHER 1
```

Use a real launch URL from app data only when testing VIEW intents — do not invent provider URLs by hand.

## Streaming deep links (title open)

On **Up Next → provider chip / Play**, the API resolves a title URL server-side:

1. Look up the title on JustWatch (GraphQL) by **TMDB id** + `TMDB_WATCH_REGION` (default `US`).
2. Pick a **flatrate** offer for that provider (Netflix, Hulu, Disney+, Prime, Max, Paramount+, Peacock, Apple TV, YouTube).
3. Unwrap JustWatch click redirects if needed; keep only **allowlisted** provider hosts.
4. `adb shell am start -a VIEW -d <url> <package>` → Health reports **`TITLE_OPENED`** when it works.

Provider chips list **all TMDB flatrate/rent** services for the title (data-based). Launch is enabled for apps wired above.

**Jellyfin** opens via item-id VIEW intent (`StartupActivity`), not a web URL. The Jellyfin Media tab plays through an active Jellyfin session when present, otherwise ADB on Rivendell.

## Health tab

**Health → Android TV** shows enablement, adb availability, preferred device, connection state, last launch result (app vs title vs playback confirmed), and installed provider packages. On the Pi LAN URL it also offers the **Pair / Wi-Fi debug…** wizard. Use **Test Connection** and **Refresh Apps**.
