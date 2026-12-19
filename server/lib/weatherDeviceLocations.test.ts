import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  clearWeatherDeviceLocationsForTests,
  decodeWeatherLocationPayload,
  encodeWeatherLocationPayload,
  findWeatherDeviceLocation,
  normalizeClientIp,
  setWeatherDeviceLocationsPathForTests,
  upsertWeatherDeviceLocation,
  deleteWeatherDeviceLocation,
} from './weatherDeviceLocations.ts';

const tmpFile = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'wx-device-loc-')),
  'weather-device-locations.json'
);

describe('weatherDeviceLocations', () => {
  before(() => {
    setWeatherDeviceLocationsPathForTests(tmpFile);
    clearWeatherDeviceLocationsForTests();
  });

  after(() => {
    clearWeatherDeviceLocationsForTests();
    setWeatherDeviceLocationsPathForTests(null);
    try {
      fs.rmSync(path.dirname(tmpFile), { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  });

  it('normalizes ipv4-mapped addresses', () => {
    assert.equal(normalizeClientIp('::ffff:192.168.1.10'), '192.168.1.10');
  });

  it('round-trips location column JSON', () => {
    const raw = encodeWeatherLocationPayload({
      latitude: 34.84,
      longitude: -119.15,
      label: 'Home',
    });
    assert.deepEqual(decodeWeatherLocationPayload(raw), {
      latitude: 34.84,
      longitude: -119.15,
      label: 'Home',
    });
  });

  it('upserts by device id and finds by ip after new device id', () => {
    clearWeatherDeviceLocationsForTests();
    const saved = upsertWeatherDeviceLocation({
      deviceId: 'device_kiosk_01',
      ip: '127.0.0.1',
      latitude: 34.84,
      longitude: -119.15,
      label: 'Pine Mountain Club, CA',
    });
    assert.ok(saved);
    assert.equal(saved!.deviceId, 'device_kiosk_01');
    assert.equal(saved!.ip, '127.0.0.1');

    const byId = findWeatherDeviceLocation({ deviceId: 'device_kiosk_01' });
    assert.equal(byId?.label, 'Pine Mountain Club, CA');

    // Browser wiped localStorage and minted a new id — IP still associates.
    const rebound = upsertWeatherDeviceLocation({
      deviceId: 'device_kiosk_02',
      ip: '127.0.0.1',
      latitude: 34.85,
      longitude: -119.16,
      label: 'Updated',
    });
    assert.equal(rebound?.deviceId, 'device_kiosk_02');
    assert.equal(findWeatherDeviceLocation({ ip: '127.0.0.1' })?.label, 'Updated');
    assert.equal(findWeatherDeviceLocation({ deviceId: 'device_kiosk_01' }), null);

    assert.equal(deleteWeatherDeviceLocation({ deviceId: 'device_kiosk_02' }), true);
    assert.equal(findWeatherDeviceLocation({ ip: '127.0.0.1' }), null);
  });
});
