import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calendarDatePacific,
  isIsoDateTodayPacific,
  msUntilNextPacificMidnight,
} from './pacificDate.js';

describe('pacificDate', () => {
  it('returns YYYY-MM-DD for Pacific calendar day', () => {
    const d = calendarDatePacific(new Date('2026-06-15T20:00:00Z'));
    assert.match(d, /^\d{4}-\d{2}-\d{2}$/);
  });

  it('matches today for Pacific calendar date', () => {
    const today = calendarDatePacific();
    assert.equal(isIsoDateTodayPacific(today), true);
    assert.equal(isIsoDateTodayPacific(`${today}T12:00:00Z`), true);
    assert.equal(isIsoDateTodayPacific('1999-01-01'), false);
    assert.equal(isIsoDateTodayPacific(null), false);
  });

  it('schedules midnight refresh within 48h', () => {
    const ms = msUntilNextPacificMidnight();
    assert.ok(ms >= 1000);
    assert.ok(ms <= 48 * 60 * 60 * 1000);
  });
});
