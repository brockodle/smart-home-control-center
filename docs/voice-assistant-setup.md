# Voice assistant setup (Alexa / Google via Home Assistant)

The kiosk drawer can send text commands to Alexa or Google Assistant through Home Assistant.
The browser never receives HA device IDs, tokens, or service names—only `destination` + `command`.

## Prerequisites

- Home Assistant reachable from this app (`HA_URL`, `HA_TOKEN` in `.env`)
- Smart Home Control Center authenticated session (same as other `/api/*` routes)
- **Required HA integrations** (neither ships with Home Assistant by default):
  - **Alexa Devices** (`alexa_devices`) — for Echo text commands
  - **Google Assistant SDK** (`google_assistant_sdk`) — for Google text commands
- If a send returns HTTP 400 “Bad Request” with no useful body, the matching integration is usually **not installed** yet
- Optional: Bluetooth headset set as the **default capture device** in Chromium / the Pi OS sound settings (Web Speech API has no mic picker)

## Config

In `config/services.json`:

```json
"voiceAssistants": {
  "default": "alexa",
  "alexa": {
    "enabled": true,
    "defaultDevice": "REPLACE_WITH_HA_ALEXA_DEVICE_ID"
  },
  "google": {
    "enabled": true
  }
}
```

- `default` — which assistant the UI selects when the browser session has no saved choice
- `alexa.defaultDevice` — Home Assistant **Alexa Devices `device_id`** (opaque id, not the friendly name). Never exposed to the frontend.
- Set `enabled: false` to hide an assistant from the drawer

`GET /api/health/config` returns only `{ default, alexa.enabled, google.enabled }` for this block.

## Alexa (Alexa Devices)

1. In Home Assistant, install **Alexa Devices** (Settings → Devices & services).
2. Authenticate your Amazon account and complete discovery so Echo devices appear.
3. Open an Echo entity and note its `device_id` attribute (Developer tools → States, or the entity’s related device info).
4. Put that value in `voiceAssistants.alexa.defaultDevice`.
5. Verify in Developer tools → Actions:

```yaml
action: alexa_devices.send_text_command
data:
  device_id: YOUR_DEVICE_ID
  text_command: what time is it
```

6. From the kiosk drawer: select **Alexa**, type or dictate a command, tap **Send**.

Do not say “Alexa” into the mic—the UI already routes to Alexa. Accidental leading wake words are stripped.

## Google (Google Assistant SDK)

1. Create a Google Cloud project and enable the **Google Assistant API**.
2. Configure OAuth credentials as required by Home Assistant’s Google Assistant SDK docs.
3. In Home Assistant, install **Google Assistant SDK** and complete the OAuth link.
4. Verify in Developer tools → Actions:

```yaml
action: google_assistant_sdk.send_text_command
data:
  command: what time is it
```

5. From the kiosk drawer: select **Google**, enter a command, tap **Send**.

Device targeting for playback (optional `media_player` on the SDK action) is not configured in v1; include the device name in the spoken/typed command when needed (e.g. “play jazz on the game room speaker”).

## Kiosk microphone

- Prefer Chromium with speech recognition available (`webkitSpeechRecognition`).
- Allow microphone permission for the kiosk origin.
- For a Bluetooth headset: pair it in the OS, set it as the default input, then restart Chromium so Web Speech uses it.
- If speech recognition is unavailable, the mic is disabled; typed commands still work.

## API

`POST /api/assistant-command` (authenticated):

```json
{ "destination": "alexa", "command": "play jazz in the game room" }
```

or `"destination": "google"`.

Responses include `ok` / `code`; failures return safe error strings without HA secrets.
