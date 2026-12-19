import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseActiveApp,
  parseApps,
  parseDeviceInfo,
  parseMediaPlayer,
} from './rokuEcpClient.js';
import { getRokuProvider, resolveChannelId } from './rokuProviderRegistry.js';

describe('rokuEcpClient parsers', () => {
  it('parses device-info', () => {
    const xml = `<?xml version="1.0"?>
<device-info>
  <model-name>Streaming Stick 4K</model-name>
  <model-number>3820X</model-number>
  <serial-number>ABC</serial-number>
  <user-device-name>Rock U</user-device-name>
  <software-version>14.1.4</software-version>
</device-info>`;
    const info = parseDeviceInfo(xml);
    assert.equal(info.modelName, 'Streaming Stick 4K');
    assert.equal(info.userDeviceName, 'Rock U');
  });

  it('parses apps list', () => {
    const xml = `<apps>
  <app id="12" version="5.1">Netflix</app>
  <app id="13">Prime Video</app>
  <app id="592369">Jellyfin</app>
</apps>`;
    const apps = parseApps(xml);
    assert.equal(apps.length, 3);
    assert.equal(apps[0].id, '12');
    assert.equal(apps[0].name, 'Netflix');
  });

  it('parses active-app', () => {
    const xml = `<active-app><app id="12" type="appl">Netflix</app></active-app>`;
    const app = parseActiveApp(xml);
    assert.equal(app?.id, '12');
    assert.equal(app?.name, 'Netflix');
  });

  it('parses media-player', () => {
    const xml = `<player state="play" error="false"><title>Example</title><position>12000</position><duration>60000</duration></player>`;
    const st = parseMediaPlayer(xml);
    assert.equal(st.state, 'play');
    assert.equal(st.title, 'Example');
    assert.equal(st.positionMs, 12000);
    assert.equal(st.durationMs, 60000);
    assert.equal(st.isLive, false);
    assert.equal(st.contentId, null);
  });

  it('parses is_live and runtime fallback', () => {
    const live = parseMediaPlayer(
      `<player state="play"><is_live>true</is_live><position>187835 ms</position><duration>220000 ms</duration></player>`
    );
    assert.equal(live.isLive, true);
    assert.equal(live.positionMs, 187835);
    assert.equal(live.durationMs, 220000);
    const runtime = parseMediaPlayer(
      `<player state="play"><runtime>887999 ms</runtime><position>6916 ms</position></player>`
    );
    assert.equal(runtime.durationMs, 887999);
    assert.equal(runtime.isLive, false);
  });

  it('extracts a YouTube video id from media-player XML', () => {
    const xml = `<player state="play" error="false"><plugin id="837" name="YouTube"/><content-id>dQw4w9WgXcQ</content-id></player>`;
    const st = parseMediaPlayer(xml);
    assert.equal(st.contentId, 'dQw4w9WgXcQ');
  });

  it('extracts a YouTube id from a stream URL and ignores channel plugin id', () => {
    const xml = `<player state="play"><plugin id="837" name="YouTube"/><stream_segment url="https://www.youtube.com/watch?v=dQw4w9WgXcQ"/></player>`;
    const st = parseMediaPlayer(xml);
    assert.equal(st.contentId, 'dQw4w9WgXcQ');
  });

  it('does not treat the YouTube channel id as content', () => {
    const xml = `<player state="play"><plugin id="837" name="YouTube"/></player>`;
    const st = parseMediaPlayer(xml);
    assert.equal(st.contentId, null);
  });
});

describe('rokuProviderRegistry', () => {
  it('resolves channel from installed apps', () => {
    const def = getRokuProvider('netflix');
    const id = resolveChannelId(def, [
      { id: '12', name: 'Netflix' },
      { id: '99', name: 'Other' },
    ]);
    assert.equal(id, '12');
  });

  it('falls back to default channel id', () => {
    assert.equal(resolveChannelId(getRokuProvider('jellyfin'), []), '592369');
  });
});
