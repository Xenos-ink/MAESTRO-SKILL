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

// The semantic palette of monitor-demo.html.
const INK = {
  mint: [110, 247, 198],
  lav: [185, 168, 255],
  cyan: [103, 216, 255],
  amber: [255, 197, 107],
  coral: [255, 125, 125],
  gold: [255, 224, 138],
  dim: [130, 151, 170],
  muted: [82, 105, 126],
  soft: [205, 222, 238],
};

// The styles of the monitor, as tokens: a token is an SGR attribute or an
// fg:<ink> that is resolved to 24-bit or to the 256-color cube when painted.
const STYLES = {
  title: ['bold', 'fg:mint'],
  accent: ['fg:amber'],
  accentBold: ['bold', 'fg:amber'],
  accentMarked: ['bold', 'underline', 'fg:amber'],
  cyan: ['fg:cyan'],
  cyanBold: ['bold', 'fg:cyan'],
  dim: ['fg:dim'],
  muted: ['fg:muted'],
  bold: ['bold'],
  rule: ['fg:muted'],
  label: ['fg:dim'],
  value: ['fg:soft'],
  mint: ['fg:mint'],
  mintBold: ['bold', 'fg:mint'],
  lav: ['fg:lav'],
  lavBold: ['bold', 'fg:lav'],
  amber: ['fg:amber'],
  amberBold: ['bold', 'fg:amber'],
  coral: ['fg:coral'],
  coralBold: ['bold', 'fg:coral'],
  gold: ['fg:gold'],
  goldBold: ['bold', 'fg:gold'],
};

const XTERM_LEVELS = [0, 95, 135, 175, 215, 255];

// The nearest 256-color cube index of an RGB triple.
function toXterm256(rgb) {
  const nearest = (value) => {
    let best = 0;
    let distance = Infinity;
    XTERM_LEVELS.forEach((level, index) => {
      const diff = Math.abs(level - value);
      if (diff < distance) {
        distance = diff;
        best = index;
      }
    });
    return best;
  };
  return 16 + 36 * nearest(rgb[0]) + 6 * nearest(rgb[1]) + nearest(rgb[2]);
}

const styleCache = new Map();

// The escape sequence of a style, or nothing when the color is off.
// `color` is true/'truecolor' for 24-bit SGR, '256' for the 256-color cube,
// and any falsy value for no SGR at all.
function style(name, color) {
  if (!color) return '';
  const tokens = STYLES[name];
  if (!tokens) return '';
  const truecolor = color === true || color === 'true' || color === 'truecolor' || color === '24bit';
  const key = `${name}|${truecolor ? 'tc' : '256'}`;
  if (styleCache.has(key)) return styleCache.get(key);
  const codes = [];
  for (const token of tokens) {
    if (token === 'bold') codes.push('1');
    else if (token === 'underline') codes.push('4');
    else if (token === 'dim') codes.push('2');
    else if (token.startsWith('fg:')) {
      const rgb = INK[token.slice(3)];
      if (!rgb) continue;
      if (truecolor) codes.push(`38;2;${rgb[0]};${rgb[1]};${rgb[2]}`);
      else codes.push(`38;5;${toXterm256(rgb)}`);
    }
  }
  const sequence = codes.length ? `\x1b[${codes.join(';')}m` : '';
  styleCache.set(key, sequence);
  return sequence;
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
  parts.push(SEQ.showCursor, SEQ.altOff);
  // The reset is an SGR sequence: a monitor started with the colors off must
  // write no SGR at all, including the teardown.
  if (options.color === undefined || options.color) parts.push(SEQ.reset);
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
