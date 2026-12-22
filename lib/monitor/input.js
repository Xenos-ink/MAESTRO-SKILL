'use strict';

// The input side of the monitor: the keys and the SGR mouse reports.
//
// The parser reads bytes, never text: an incomplete sequence is kept until
// the rest of it arrives, a malformed one is dropped, and a number is
// bounded before it becomes a coordinate. Nothing that is not a known key or
// a known mouse report ever reaches the UI.

const ESC_TIMEOUT = 30; // ms: how long a lone ESC waits for the rest of it

const KEYS = {
  A: 'up',
  B: 'down',
  C: 'right',
  D: 'left',
  H: 'home',
  F: 'end',
  Z: 'backtab',
  P: 'up',
  Q: 'down',
  R: 'right',
  S: 'left',
};

const TILDE = {
  1: 'home',
  2: 'insert',
  3: 'delete',
  4: 'end',
  5: 'pageup',
  6: 'pagedown',
  7: 'home',
  8: 'end',
};

const CONTROL = {
  0x03: 'c',
  0x08: 'backspace',
  0x09: 'tab',
  0x0a: 'enter',
  0x0d: 'enter',
  0x7f: 'backspace',
};

// The key of a control byte, or null when the byte means nothing.
function controlKey(code) {
  if (code === 0x1b) return 'esc';
  if (code === 0x20) return 'space';
  const name = CONTROL[code];
  return name || null;
}

// An SGR mouse report: the button, the modifiers and the cell (1 based).
function mouseEvent(cb, cx, cy, final) {
  if (!Number.isInteger(cb) || cb < 0 || cb > 255) return null;
  if (!Number.isInteger(cx) || !Number.isInteger(cy)) return null;
  if (cx < 1 || cy < 1 || cx > 10000 || cy > 10000) return null;
  const button = cb & 3;
  const wheel = cb & 64;
  let name = 'none';
  if (wheel) name = button === 0 ? 'wheelUp' : 'wheelDown';
  else if (button === 0) name = 'left';
  else if (button === 1) name = 'middle';
  else if (button === 2) name = 'right';
  const action = final === 'm' ? 'release' : cb & 32 ? 'motion' : 'press';
  return {
    type: 'mouse',
    button: name,
    action,
    col: cx,
    row: cy,
    shift: Boolean(cb & 4),
    alt: Boolean(cb & 8),
    ctrl: Boolean(cb & 16),
  };
}

// The event of a CSI sequence, or null when the sequence is not one.
function csiEvent(params, final) {
  if (params.startsWith('<')) {
    const parts = params.slice(1).split(';');
    if (parts.length !== 3) return null;
    const cb = Number.parseInt(parts[0], 10);
    const cx = Number.parseInt(parts[1], 10);
    const cy = Number.parseInt(parts[2], 10);
    if (!Number.isInteger(cb) || !Number.isInteger(cx) || !Number.isInteger(cy)) return null;
    return mouseEvent(cb, cx, cy, final);
  }
  if (final === '~') {
    const code = Number.parseInt(params, 10);
    const key = TILDE[code];
    return key ? { type: 'key', key, ctrl: false, shift: false } : null;
  }
  const key = KEYS[final];
  if (key) return { type: 'key', key, ctrl: false, shift: false };
  return null;
}

// A parser of one input stream. `emit` receives the events.
function createParser(emit) {
  let buffer = '';
  let timer = null;

  const cancel = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };

  // What is left when a sequence stops in the middle: the tail is kept.
  const flush = () => {
    cancel();
    const rest = buffer;
    buffer = '';
    if (rest === '\x1b') emit({ type: 'key', key: 'esc', ctrl: false, shift: false });
    // Anything else is an incomplete or a malformed sequence: it is dropped.
  };

  const schedule = () => {
    if (timer) return;
    timer = setTimeout(flush, ESC_TIMEOUT);
    if (typeof timer.unref === 'function') timer.unref();
  };

  // Reads one escape sequence at `index`.
  //   {status:'ok', event, next} | {status:'incomplete'} | {status:'invalid', next}
  const readEscape = (text, index) => {
    const next = text[index + 1];
    if (next === undefined) return { status: 'incomplete' };
    if (next === '[') {
      let j = index + 2;
      while (j < text.length) {
        const code = text.charCodeAt(j);
        if (code === 0x1b) return { status: 'invalid', next: j };
        if (code >= 0x40 && code <= 0x7e) {
          const event = csiEvent(text.slice(index + 2, j), text[j]);
          return { status: 'ok', event, next: j + 1 };
        }
        j += 1;
      }
      return { status: 'incomplete' };
    }
    if (next === 'O') {
      const final = text[index + 2];
      if (final === undefined) return { status: 'incomplete' };
      const event = csiEvent('', final);
      return { status: 'ok', event, next: index + 3 };
    }
    return { status: 'invalid', next: index + 1 };
  };

  const push = (chunk) => {
    cancel();
    buffer += String(chunk === null || chunk === undefined ? '' : chunk);
    let index = 0;
    while (index < buffer.length) {
      const ch = buffer[index];
      if (ch === '\x1b') {
        const seq = readEscape(buffer, index);
        if (seq.status === 'incomplete') break;
        if (seq.status === 'invalid') {
          index = seq.next;
          continue;
        }
        if (seq.event) emit(seq.event);
        index = seq.next;
        continue;
      }
      const code = buffer.charCodeAt(index);
      if (code <= 0x20 || code === 0x7f) {
        const key = controlKey(code);
        if (key) {
          emit({
            type: 'key',
            key,
            ctrl: code < 0x20 && key !== 'tab' && key !== 'enter' && key !== 'space',
            shift: false,
          });
        }
        index += 1;
        continue;
      }
      const cp = buffer.codePointAt(index);
      const size = cp > 0xffff ? 2 : 1;
      emit({
        type: 'key',
        key: String.fromCodePoint(cp),
        ctrl: false,
        shift: cp >= 0x41 && cp <= 0x5a,
      });
      index += size;
    }
    buffer = buffer.slice(index);
    if (buffer) schedule();
  };

  return {
    push,
    flush,
    reset() {
      cancel();
      buffer = '';
    },
  };
}

module.exports = { createParser, csiEvent, mouseEvent, ESC_TIMEOUT };
