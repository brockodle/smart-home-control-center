import type { OskTarget } from './osk';

/** Collapse selection and move the proxy caret by `delta` characters. */
export function moveCaret(el: OskTarget, delta: number): void {
  const len = el.value.length;
  const start = el.selectionStart ?? len;
  const end = el.selectionEnd ?? len;
  let caret: number;
  if (start !== end) {
    caret = delta < 0 ? Math.min(start, end) : Math.max(start, end);
  } else {
    caret = Math.max(0, Math.min(len, start + delta));
  }
  try {
    el.setSelectionRange(caret, caret);
    el.focus({ preventScroll: true });
  } catch {
    /* ignore */
  }
}

/** Map a screen tap to a character index inside the OSK proxy field. */
export function caretIndexFromPoint(
  el: OskTarget,
  clientX: number,
  clientY: number
): number {
  if (el instanceof HTMLTextAreaElement) {
    return caretIndexFromPointTextarea(el, clientX, clientY);
  }
  return caretIndexFromPointInput(el, clientX);
}

function caretIndexFromPointInput(el: HTMLInputElement, clientX: number): number {
  const value = el.value;
  if (!value.length) return 0;

  const style = window.getComputedStyle(el);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return value.length;

  ctx.font = style.font;
  const rect = el.getBoundingClientRect();
  const paddingLeft = parseFloat(style.paddingLeft) || 0;
  const relativeX = clientX - rect.left - paddingLeft + el.scrollLeft;

  let best = 0;
  for (let i = 0; i <= value.length; i++) {
    const w = ctx.measureText(value.slice(0, i)).width;
    if (w > relativeX) break;
    best = i;
  }
  return best;
}

function caretIndexFromPointTextarea(
  el: HTMLTextAreaElement,
  clientX: number,
  clientY: number
): number {
  const value = el.value;
  if (!value.length) return 0;

  const style = window.getComputedStyle(el);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return value.length;

  ctx.font = style.font;
  const rect = el.getBoundingClientRect();
  const paddingLeft = parseFloat(style.paddingLeft) || 0;
  const paddingTop = parseFloat(style.paddingTop) || 0;
  const lineHeight =
    parseFloat(style.lineHeight) ||
    (parseFloat(style.fontSize) || 16) * 1.25;

  const relativeX = clientX - rect.left - paddingLeft + el.scrollLeft;
  const relativeY = clientY - rect.top - paddingTop + el.scrollTop;
  const row = Math.max(0, Math.floor(relativeY / lineHeight));

  const lines = value.split('\n');
  let lineStart = 0;
  let lineIndex = 0;
  for (let i = 0; i < lines.length; i++) {
    if (i >= row) break;
    lineStart += lines[i]!.length + 1;
    lineIndex = i + 1;
  }
  if (lineIndex >= lines.length) lineIndex = lines.length - 1;

  const line = lines[lineIndex] ?? '';
  let offset = 0;
  for (let i = 0; i <= line.length; i++) {
    const w = ctx.measureText(line.slice(0, i)).width;
    if (w > relativeX) break;
    offset = i;
  }
  return Math.min(value.length, lineStart + offset);
}
