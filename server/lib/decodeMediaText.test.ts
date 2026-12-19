import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeMediaText } from './decodeMediaText.js';

describe('decodeMediaText', () => {
  it('decodes common HTML entities', () => {
    assert.equal(decodeMediaText('Tom &amp; Jerry'), 'Tom & Jerry');
    assert.equal(decodeMediaText("It&#39;s Fine"), "It's Fine");
    assert.equal(decodeMediaText('A &#x2014; B'), 'A — B');
  });

  it('decodes literal unicode escapes', () => {
    assert.equal(decodeMediaText('Hello\\u0026World'), 'Hello&World');
  });

  it('trims and handles empty', () => {
    assert.equal(decodeMediaText('  hi  '), 'hi');
    assert.equal(decodeMediaText(null), '');
    assert.equal(decodeMediaText(undefined), '');
  });
});
