# Android APK (Capacitor thin shell)

The APK is a trusted WebView that loads:

`https://cinema.example.com/picontrol`

It does **not** bundle the SPA. Web/API fixes deploy on the Pi as usual; rebuild the APK only for icons, app id, or `server.url` changes.

## Prerequisites

- **JDK 17** (Temurin/Zulu). Newer JDKs (e.g. 25) can fail Gradle with `Unsupported class file major version …` — set `JAVA_HOME` to JDK 17 before `./gradlew`.
- Android Studio (SDK + platform-tools)
- Node deps: `npm install`

## Configure

[`capacitor.config.ts`](../capacitor.config.ts):

- `appId`: `com.brockbitdesign.picontrol`
- `server.url`: public HTTPS URL (must match Cloudflare / Caddy)

## Sync & open

```bash
npm run apk:sync    # copies capacitor-www + updates native project
npm run apk:open    # opens Android Studio
```

Or from CLI (debug sideload):

```bash
npm run apk:sync
cd android
./gradlew assembleDebug
# APK: android/app/build/outputs/apk/debug/app-debug.apk
adb install -r app/build/outputs/apk/debug/app-debug.apk
```

## First launch

1. Device needs network access to the public URL (and will hit **Cloudflare Access**, then app TOTP).
2. LAN-only Pi URL is unchanged for the kiosk; this APK is for remote/phone use.

## Release signing

Use Android Studio **Generate Signed Bundle / APK** or a release keystore with `assembleRelease`. Not configured in-repo by default.
