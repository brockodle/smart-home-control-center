import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { moveCaret } from './oskCaret.js';

function mockField(value: string, start: number, end = start) {
  let selectionStart = start;
  let selectionEnd = end;
  return {
    value,
    get selectionStart() {
      return selectionStart;
    },
    get selectionEnd() {
      return selectionEnd;
    },
    setSelectionRange(s: number, e: number) {
      selectionStart = s;
      selectionEnd = e;
    },
    focus() {},
  } as HTMLInputElement;
}

describe('oskCaret', () => {
  it('moves a collapsed caret left and right', () => {
    const el = mockField('abcd', 2);
    moveCaret(el, -1);
    assert.equal(el.selectionStart, 1);
    moveCaret(el, 1);
    assert.equal(el.selectionStart, 2);
  });

  it('collapses a selection toward the edge when moving', () => {
    const el = mockField('abcd', 1, 3);
    moveCaret(el, -1);
    assert.equal(el.selectionStart, 1);
    assert.equal(el.selectionEnd, 1);
    el.setSelectionRange(1, 3);
    moveCaret(el, 1);
    assert.equal(el.selectionStart, 3);
    assert.equal(el.selectionEnd, 3);
  });
});
