'use strict';

// The terminal side of the monitor: the control sequences it writes, the
// colors it uses and the way it enters and leaves the alternate screen.
//
// Every sequence of this file is a constant. Data never becomes a sequence:
// the renderer only ever concatenates these constants with text that
// lib/monitor/safe.js has already stripped of control characters.

const cells = require('./cells.js');
const safe = require('./safe.js');

const SEQ = {
  altOn: '\x1b[?1049h',
  altOff: '\x1b[?1049l',
  hideCursor: '\x1b[?25l',
  showCursor: '\x1b[?25h',
  mouseOn: '\x1b[?1000h\x1b[?1006h',
  mouseOff: '\x1b[?1006l\x1b[?1000l',
  home: '\x1b[H',
  clearScreen: '\x1b[2J',
  clearLine: '\x1b[K',
  clearBelow: '\x1b[J',
  reset: '\x1b[0m',
};

// The palette: one amber accent for the current selection, one cyan for the
// structure, and the dim attributes for everything secondary. Nothing else.
const STYLES = {
  title: ['\x1b[1m', '\x1b[38;5;81m'],
  accent: ['\x1b[38;5;214m'],
  accentBold: ['\x1b[1m', '\x1b[38;5;214m'],
  accentMarked: ['\x1b[1m', '\x1b[4m', '\x1b[38;5;214m'],
  cyan: ['\x1b[38;5;81m'],
  cyanBold: ['\x1b[1m', '\x1b[38;5;81m'],
  dim: ['\x1b[2m'],
  muted: ['\x1b[2m'],
  bold: ['\x1b[1m'],
  rule: ['\x1b[2m'],
  label: ['\x1b[2m'],
};

// The escape sequence of a style, or nothing when the color is off.
function style(name, color) {
  if (!color) return '';
  const codes = STYLES[name];
  if (!codes) return '';
  return codes.join('');
}

// Enters the alternate screen and hides the cursor.
function enter(output, options = {}) {
  const parts = [SEQ.altOn, SEQ.hideCursor];
  if (options.mouse) parts.push(SEQ.mouseOn);
  parts.push(SEQ.clearScreen, SEQ.home);
  output.write(parts.join(''));
}

// Leaves the alternate screen, shows the cursor again and stops the mouse
// reporting. The order matters: the last cursor sequence and the last
// alternate screen sequence must be the restoring ones.
function leave(output, options = {}) {
  const parts = [];
  if (options.mouse) parts.push(SEQ.mouseOff);
  parts.push(SEQ.showCursor, SEQ.altOff, SEQ.reset);
  output.write(parts.join(''));
}

// A renderer that only writes what changed: the rows that did not change are
// left alone, so the screen never flashes and the text never blinks.
function createRenderer() {
  let cache = { cols: 0, rows: [] };

  const signature = (spans) => JSON.stringify(spans.map((span) => [span.style, span.text]));

  const render = (output, rows, cols) => {
    const parts = [];
    const signatures = [];
    rows.forEach((raw, index) => {
      const spans = cells.clipSpans(raw, Math.max(1, cols - 1));
      const mark = signature(spans);
      signatures.push(mark);
      if (cache.cols === cols && cache.rows[index] === mark) return;
      parts.push(`\x1b[${index + 1};1H`);
      for (const span of spans) {
        if (!span.text) continue;
        // The last gate: whatever a span carries, only printable text and
        // the styles of this file ever reach the terminal.
        const text = safe.stripControl(span.text);
        if (!text) continue;
        if (span.style) parts.push(span.style);
        parts.push(text);
        if (span.style) parts.push(SEQ.reset);
      }
      parts.push(SEQ.clearLine);
    });
    // The rows that are gone are cleared, so a smaller frame leaves nothing
    // behind.
    for (let index = rows.length; index < cache.rows.length; index += 1) {
      parts.push(`\x1b[${index + 1};1H`);
      parts.push(SEQ.clearLine);
    }
    cache = { cols, rows: signatures };
    const text = parts.join('');
    if (text) output.write(text);
    return text.length;
  };

  return {
    render,
    // A new frame is drawn from scratch: the terminal was resized, or the
    // screen was written by something else.
    reset() {
      cache = { cols: 0, rows: [] };
    },
  };
}

module.exports = { SEQ, STYLES, style, enter, leave, createRenderer };
