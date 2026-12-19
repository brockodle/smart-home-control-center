import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeWakeWord } from './sanitizeWakeWord.ts';

describe('sanitizeWakeWord (client)', () => {
  it('matches server behavior for leading wake words', () => {
    assert.equal(sanitizeWakeWord('Alexa, play jazz'), 'play jazz');
    assert.equal(sanitizeWakeWord('Hey Google turn off the TV'), 'turn off the TV');
    assert.equal(sanitizeWakeWord('Play the song Google Me'), 'Play the song Google Me');
  });
});
