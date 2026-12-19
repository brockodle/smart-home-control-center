import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveIsNight, resolveWeatherAtmosphere } from './weatherAtmosphere.js';

describe('resolveIsNight', () => {
  it('uses sunrise/sunset window', () => {
    const sunrise = '2026-09-03T06:30:00';
    const sunset = '2026-09-03T19:45:00';
    assert.equal(
      resolveIsNight({
        sunrise,
        sunset,
        now: new Date('2026-09-03T12:00:00'),
      }),
      false
    );
    assert.equal(
      resolveIsNight({
        sunrise,
        sunset,
        now: new Date('2026-09-03T21:00:00'),
      }),
      true
    );
    assert.equal(
      resolveIsNight({
        sunrise,
        sunset,
        now: new Date('2026-09-03T05:00:00'),
      }),
      true
    );
  });

  it('falls back to isDay when sun times missing', () => {
    assert.equal(resolveIsNight({ isDay: true }), false);
    assert.equal(resolveIsNight({ isDay: false }), true);
  });
});

describe('resolveWeatherAtmosphere night', () => {
  it('marks clear night atmosphere and deepens sky', () => {
    const day = resolveWeatherAtmosphere({
      temperature: 68,
      unit: 'F',
      conditionCode: 0,
      isNight: false,
    });
    const night = resolveWeatherAtmosphere({
      temperature: 68,
      unit: 'F',
      conditionCode: 0,
      isNight: true,
    });
    assert.equal(day.primary, 'clear');
    assert.equal(night.primary, 'clear');
    assert.equal(day.isNight, false);
    assert.equal(night.isNight, true);
    assert.notEqual(day.palette.sky0, night.palette.sky0);
    assert.equal(night.cssVars['--wx-night'], '1');
  });
});
