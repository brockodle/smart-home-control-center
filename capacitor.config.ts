import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Thin native shell: the WebView loads the live public HTTPS app.
 * Rebuild the APK only when changing app id, icons, or server.url.
 */
const config: CapacitorConfig = {
  appId: 'com.brockbitdesign.picontrol',
  appName: 'Smart Home Control Center',
  webDir: 'capacitor-www',
  server: {
    url: 'https://cinema.example.com/picontrol/',
    cleartext: false,
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
