import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseForegroundPackage } from './androidTvAdbService.js';
import {
  displayNameForPackage,
  needsAdbAppEnrichment,
} from './androidTvForegroundApp.js';

describe('parseForegroundPackage', () => {
  it('reads mCurrentFocus / mFocusedApp / topResumedActivity', () => {
    const blob = `
  mCurrentFocus=Window{d3ec316 u0 com.hulu.livingroomplus/com.hulu.livingroomplus.WKFactivity}
  mFocusedApp=ActivityRecord{a186b5d u0 com.hulu.livingroomplus/.WKFactivity t2440}
    topResumedActivity=ActivityRecord{a186b5d u0 com.netflix.ninja/.MainActivity t1}
`;
    assert.equal(parseForegroundPackage(blob), 'com.hulu.livingroomplus');
  });

  it('falls back to topResumedActivity', () => {
    const blob =
      '    topResumedActivity=ActivityRecord{a186b5d u0 com.netflix.ninja/.MainActivity t1}';
    assert.equal(parseForegroundPackage(blob), 'com.netflix.ninja');
  });

  it('returns null when no focus line', () => {
    assert.equal(parseForegroundPackage('nothing here'), null);
  });
});

describe('needsAdbAppEnrichment', () => {
  it('needs enrich when on with empty app attrs', () => {
    assert.equal(needsAdbAppEnrichment('on', { app_name: '', app_id: '', source: '' }), true);
    assert.equal(needsAdbAppEnrichment('on', {}), true);
  });

  it('skips when app is already set or state is idle', () => {
    assert.equal(needsAdbAppEnrichment('on', { app_name: 'Netflix' }), false);
    assert.equal(needsAdbAppEnrichment('idle', {}), false);
    assert.equal(needsAdbAppEnrichment('off', {}), false);
  });
});

describe('displayNameForPackage', () => {
  it('maps known provider packages', () => {
    assert.equal(displayNameForPackage('com.hulu.livingroomplus'), 'Hulu');
    assert.equal(displayNameForPackage('com.netflix.ninja'), 'Netflix');
  });
});
