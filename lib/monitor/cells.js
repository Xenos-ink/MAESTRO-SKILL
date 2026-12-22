'use strict';

// The cell arithmetic of the monitor.
//
// A terminal is measured in cells, not in characters: a CJK glyph or an emoji
// takes two cells, a combining mark takes none, and a surrogate pair is one
// character that must never be cut in half. Every clip, every pad and every
// wrap of the UI goes through here, so a hostile or a wide string can never
// break the layout.
//
// Node built-ins only; CommonJS; this module never writes anything.

const ZERO_WIDTH = [
  [0x0300, 0x036f], // combining diacritical marks
  [0x0483, 0x0489], // Cyrillic
  [0x0591, 0x05bd], // Hebrew
  [0x05bf, 0x05bf],
  [0x05c1, 0x05c2],
  [0x05c4, 0x05c5],
  [0x05c7, 0x05c7],
  [0x0610, 0x061a], // Arabic
  [0x064b, 0x065f],
  [0x0670, 0x0670],
  [0x06d6, 0x06dc],
  [0x06df, 0x06e4],
  [0x06e7, 0x06e8],
  [0x06ea, 0x06ed],
  [0x0711, 0x0711],
  [0x0730, 0x074a],
  [0x07a6, 0x07b0],
  [0x07eb, 0x07f3],
  [0x0816, 0x0819],
  [0x081b, 0x0823],
  [0x0825, 0x0827],
  [0x0829, 0x082d],
  [0x0859, 0x085b],
  [0x08e3, 0x0903],
  [0x093a, 0x093c],
  [0x093e, 0x094f],
  [0x0951, 0x0957],
  [0x0962, 0x0963],
  [0x0981, 0x0983],
  [0x09bc, 0x09bc],
  [0x09be, 0x09cd],
  [0x09d7, 0x09d7],
  [0x09e2, 0x09e3],
  [0x0a01, 0x0a03],
  [0x0a3c, 0x0a51],
  [0x0a70, 0x0a71],
  [0x0a75, 0x0a75],
  [0x0a81, 0x0a83],
  [0x0abc, 0x0acd],
  [0x0ae2, 0x0ae3],
  [0x0b01, 0x0b03],
  [0x0b3c, 0x0b57],
  [0x0b82, 0x0b83],
  [0x0bbe, 0x0bcd],
  [0x0bd7, 0x0bd7],
  [0x0c00, 0x0c03],
  [0x0c3e, 0x0c56],
  [0x0c81, 0x0c83],
  [0x0cbc, 0x0cd6],
  [0x0d00, 0x0d03],
  [0x0d3b, 0x0d4d],
  [0x0d57, 0x0d57],
  [0x0e31, 0x0e31],
  [0x0e34, 0x0e3a],
  [0x0e47, 0x0e4e],
  [0x0eb1, 0x0eb1],
  [0x0eb4, 0x0ebc],
  [0x0ec8, 0x0ecd],
  [0x0f18, 0x0f19],
  [0x0f35, 0x0f35],
  [0x0f37, 0x0f37],
  [0x0f39, 0x0f39],
  [0x0f3e, 0x0f3f],
  [0x0f71, 0x0f84],
  [0x0f86, 0x0f87],
  [0x0f8d, 0x0fbc],
  [0x0fc6, 0x0fc6],
  [0x102b, 0x103e],
  [0x1056, 0x1059],
  [0x105e, 0x1060],
  [0x1062, 0x1064],
  [0x1067, 0x106d],
  [0x108d, 0x108d],
  [0x108f, 0x108f],
  [0x109a, 0x109d],
  [0x135d, 0x135f],
  [0x1712, 0x1714],
  [0x1732, 0x1734],
  [0x1752, 0x1753],
  [0x1772, 0x1773],
  [0x17b4, 0x17d3],
  [0x180b, 0x180d],
  [0x1885, 0x1886],
  [0x18a9, 0x18a9],
  [0x1920, 0x193b],
  [0x1a17, 0x1a1b],
  [0x1a55, 0x1a5e],
  [0x1a60, 0x1a7c],
  [0x1ab0, 0x1aff],
  [0x1b00, 0x1b04],
  [0x1b34, 0x1b44],
  [0x1b6b, 0x1b73],
  [0x1b80, 0x1b82],
  [0x1ba1, 0x1bad],
  [0x1be6, 0x1bf3],
  [0x1c24, 0x1c37],
  [0x1cd0, 0x1cd2],
  [0x1cd4, 0x1ce8],
  [0x1ced, 0x1ced],
  [0x1cf2, 0x1cf4],
  [0x1cf8, 0x1cf9],
  [0x1dc0, 0x1dff],
  [0x200b, 0x200f], // zero width space and the bidi marks
  [0x2028, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x206f],
  [0x20d0, 0x20f0],
  [0x2cef, 0x2cf1],
  [0x2d7f, 0x2d7f],
  [0x2de0, 0x2dff],
  [0x302a, 0x302f],
  [0x3099, 0x309a],
  [0xa66f, 0xa672],
  [0xa674, 0xa67d],
  [0xa69e, 0xa69f],
  [0xa6f0, 0xa6f1],
  [0xfe00, 0xfe0f], // variation selectors
  [0xfe20, 0xfe2f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
];

const WIDE = [
  [0x1100, 0x115f], // Hangul jamo
  [0x2329, 0x232a],
  [0x2e80, 0x303e], // CJK radicals and punctuation
  [0x3041, 0x33ff], // kana, CJK compatibility
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff], // CJK unified ideographs
  [0xa000, 0xa4cf],
  [0xa960, 0xa97f],
  [0xac00, 0xd7a3], // Hangul syllables
  [0xf900, 0xfaff],
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60], // fullwidth forms
  [0xffe0, 0xffe6],
  [0x16fe0, 0x16fe4],
  [0x17000, 0x18aff],
  [0x1b000, 0x1b2ff],
  [0x1f004, 0x1f004],
  [0x1f0cf, 0x1f0cf],
  [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a],
  [0x1f200, 0x1f320],
  [0x1f32d, 0x1f335],
  [0x1f337, 0x1f37c],
  [0x1f37e, 0x1f393],
  [0x1f3a0, 0x1f3ca],
  [0x1f3cf, 0x1f3d3],
  [0x1f3e0, 0x1f3f0],
  [0x1f3f4, 0x1f3f4],
  [0x1f3f8, 0x1f43e],
  [0x1f440, 0x1f440],
  [0x1f442, 0x1f4fc],
  [0x1f4ff, 0x1f53d],
  [0x1f54b, 0x1f54e],
  [0x1f550, 0x1f567],
  [0x1f57a, 0x1f57a],
  [0x1f595, 0x1f596],
  [0x1f5a4, 0x1f5a4],
  [0x1f5fb, 0x1f64f],
  [0x1f680, 0x1f6c5],
  [0x1f6cc, 0x1f6cc],
  [0x1f6d0, 0x1f6d2],
  [0x1f6eb, 0x1f6ec],
  [0x1f6f4, 0x1f6fc],
  [0x1f7e0, 0x1f7eb],
  [0x1f90c, 0x1f93a],
  [0x1f93c, 0x1f945],
  [0x1f947, 0x1f9ff],
  [0x1fa70, 0x1faff],
  [0x20000, 0x2fffd],
  [0x30000, 0x3fffd],
];

function inRanges(cp, ranges) {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < ranges[mid][0]) hi = mid - 1;
    else if (cp > ranges[mid][1]) lo = mid + 1;
    else return true;
  }
  return false;
}

// The cells one code point takes.
function charWidth(cp) {
  if (!Number.isFinite(cp) || cp <= 0) return 0;
  if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0; // a control byte is never drawn
  if (cp === 0x200d) return 0; // the joiner of an emoji sequence
  if (inRanges(cp, ZERO_WIDTH)) return 0;
  if (inRanges(cp, WIDE)) return 2;
  return 1;
}

// The cells a string takes.
function stringWidth(text) {
  let width = 0;
  for (const ch of String(text === null || text === undefined ? '' : text)) {
    width += charWidth(ch.codePointAt(0));
  }
  return width;
}

// Cuts a string to `max` cells. A surrogate pair and a combining mark are
// never separated from what they belong to.
function clip(text, max) {
  const limit = Number.isFinite(max) ? Math.floor(max) : 0;
  if (limit <= 0) return '';
  let width = 0;
  let out = '';
  for (const ch of String(text === null || text === undefined ? '' : text)) {
    const w = charWidth(ch.codePointAt(0));
    if (width + w > limit) break;
    out += ch;
    width += w;
  }
  return out;
}

// Cuts a string to `max` cells and says so when it cuts.
function truncate(text, max) {
  const limit = Number.isFinite(max) ? Math.floor(max) : 0;
  const source = String(text === null || text === undefined ? '' : text);
  if (limit <= 0) return '';
  if (stringWidth(source) <= limit) return source;
  if (limit === 1) return '…';
  return `${clip(source, limit - 1)}…`;
}

// Cuts the end of a string to `max` cells. The cells are counted from the
// end, so a wide glyph is never cut in half.
function clipTail(text, max) {
  const limit = Number.isFinite(max) ? Math.floor(max) : 0;
  if (limit <= 0) return '';
  const chars = [...String(text === null || text === undefined ? '' : text)];
  let width = 0;
  let out = '';
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const w = charWidth(chars[i].codePointAt(0));
    if (width + w > limit) break;
    out = chars[i] + out;
    width += w;
  }
  return out;
}

// Cuts a string to `max` cells and keeps its head and its tail. A long run
// id stays readable and two ids never end up with the same handle.
function truncateMiddle(text, max) {
  const limit = Number.isFinite(max) ? Math.floor(max) : 0;
  const source = String(text === null || text === undefined ? '' : text);
  if (limit <= 0) return '';
  if (stringWidth(source) <= limit) return source;
  if (limit === 1) return '…';
  const headCells = Math.ceil((limit - 1) / 2);
  const tailCells = limit - 1 - headCells;
  const head = clip(source, headCells);
  const rest = source.slice(head.length);
  const tail = clipTail(rest, tailCells);
  return tail ? `${head}…${tail}` : `${head}…`;
}

// Pads a string to `width` cells.
function padEnd(text, width) {
  const source = String(text === null || text === undefined ? '' : text);
  const w = stringWidth(source);
  return w >= width ? source : source + ' '.repeat(width - w);
}

// Wraps a text into lines of at most `max` cells. The line breaks of the text
// are kept; a word longer than the line is cut at a cell boundary.
function wrap(text, max) {
  const limit = Math.max(1, Number.isFinite(max) ? Math.floor(max) : 1);
  const out = [];
  for (const raw of String(text === null || text === undefined ? '' : text).split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (line.trim() === '') {
      out.push('');
      continue;
    }
    let current = '';
    let width = 0;
    const push = (word) => {
      const w = stringWidth(word);
      if (w <= limit) {
        current = word;
        width = w;
        return;
      }
      let rest = word;
      while (stringWidth(rest) > limit) {
        const head = clip(rest, limit);
        out.push(head);
        rest = rest.slice(head.length);
      }
      current = rest;
      width = stringWidth(rest);
    };
    for (const word of line.split(/\s+/)) {
      if (word === '') continue;
      if (current === '') {
        push(word);
        continue;
      }
      if (width + 1 + stringWidth(word) <= limit) {
        current += ` ${word}`;
        width += 1 + stringWidth(word);
        continue;
      }
      out.push(current);
      push(word);
    }
    out.push(current);
  }
  return out.length ? out : [''];
}

// Clips a list of spans so that they fit in `width` cells.
function clipSpans(spans, width) {
  const limit = Math.max(0, Math.floor(width));
  const out = [];
  let used = 0;
  for (const span of spans) {
    if (used >= limit) break;
    const text = clip(span.text, limit - used);
    if (!text) continue;
    out.push({ ...span, text });
    used += stringWidth(text);
  }
  return out;
}

module.exports = {
  charWidth,
  stringWidth,
  clip,
  clipTail,
  truncate,
  truncateMiddle,
  padEnd,
  wrap,
  clipSpans,
};
