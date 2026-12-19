import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeWakeWord } from './sanitizeWakeWord.js';

describe('sanitizeWakeWord', () => {
  it('strips leading Alexa wake phrases', () => {
    assert.equal(sanitizeWakeWord('Alexa, play jazz'), 'play jazz');
    assert.equal(sanitizeWakeWord('Alexa play jazz'), 'play jazz');
    assert.equal(sanitizeWakeWord('hey Alexa turn off the lights'), 'turn off the lights');
    assert.equal(sanitizeWakeWord('HEY ALEXA, resume my audiobook'), 'resume my audiobook');
  });

  it('strips leading Google wake phrases', () => {
    assert.equal(sanitizeWakeWord('Hey Google turn off the TV'), 'turn off the TV');
    assert.equal(sanitizeWakeWord('OK Google, set a timer for 10 minutes'), 'set a timer for 10 minutes');
    assert.equal(sanitizeWakeWord('Okay Google what is the weather'), 'what is the weather');
    assert.equal(sanitizeWakeWord('Google play jazz'), 'play jazz');
  });

  it('does not strip wake words mid-sentence', () => {
    assert.equal(sanitizeWakeWord('Play the song Google Me'), 'Play the song Google Me');
    assert.equal(sanitizeWakeWord('Ask Alexa for the weather later'), 'Ask Alexa for the weather later');
  });

  it('handles empty and already-clean commands', () => {
    assert.equal(sanitizeWakeWord(''), '');
    assert.equal(sanitizeWakeWord('   '), '');
    assert.equal(sanitizeWakeWord('Play jazz in the game room'), 'Play jazz in the game room');
  });
});
