'use strict';

// PHASE-01 p01t1 — test-first acceptance suite for:
//   1. smooth, scroll-preserving live polling in lib/monitor/web-ui.js,
//   2. strictly valid quoted single-line YAML frontmatter in SKILL.md and
//      every skills/*/SKILL.md,
//   3. subagent tiering / delegation / brief / context-economy alignment in
//      maestro-review, maestro-test and maestro-setup.
//
// The web client is executed inside node:vm against a lightweight DOM mock
// with deterministic manual timers and an in-memory fetch mock (no real
// network, no real intervals, zero external dependencies).
//
// Written test-first: the scroll/no-wipe behavior, quoted frontmatter and
// companion doctrine alignment are not implemented yet, so the relevant
// cases fail on assertions (never on fixture or syntax mistakes) until the
// fixes land.

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const { client } = require('../../lib/monitor/web-ui.js');

/* ==========================================================================
   YAML FRONTMATTER
   ========================================================================== */

function normalize(text) {
  return String(text).replace(/\s+/g, ' ').trim();
}

function skillFiles() {
  const files = [path.join(REPO_ROOT, 'SKILL.md')];
  const skillsDir = path.join(REPO_ROOT, 'skills');
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(skillsDir, entry.name, 'SKILL.md');
    if (fs.existsSync(file)) files.push(file);
  }
  return files;
}

function validateScalarValue(value) {
  const issues = [];
  if (!value) return ['empty scalar'];
  if (value[0] === '"') {
    let closed = false;
    let i = 1;
    while (i < value.length) {
      const ch = value[i];
      if (ch === '\\') {
        i += 2;
        continue;
      }
      if (ch === '"') {
        if (i === value.length - 1) closed = true;
        else issues.push('unescaped inner double quote or trailing text after the closing quote');
        break;
      }
      i += 1;
    }
    if (!closed) issues.push('double-quoted value is not closed');
  } else if (value[0] === "'") {
    let closed = false;
    let i = 1;
    while (i < value.length) {
      if (value[i] === "'") {
        if (value[i + 1] === "'") {
          i += 2;
          continue;
        }
        if (i === value.length - 1) closed = true;
        else issues.push('unescaped inner single quote or trailing text after the closing quote');
        break;
      }
      i += 1;
    }
    if (!closed) issues.push('single-quoted value is not closed');
  } else if (/:[ \t]/.test(value)) {
    issues.push('unquoted scalar contains ": "');
  }
  return issues;
}

function frontmatterIssues(text) {
  const issues = [];
  const lines = String(text).split(/\r?\n/);
  if (lines[0] !== '---') {
    issues.push('does not start with an opening --- line');
    return issues;
  }
  const end = lines.indexOf('---', 1);
  if (end < 0) {
    issues.push('missing closing --- line');
    return issues;
  }
  const body = lines.slice(1, end);
  const keys = {};
  body.forEach((line, index) => {
    const lineNo = index + 2;
    if (!line.trim()) return;
    if (/^\s/.test(line)) {
      issues.push(`line ${lineNo}: indented continuation is not a single-line scalar`);
      return;
    }
    const match = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line);
    if (!match) {
      issues.push(`line ${lineNo}: not a simple "key: value" frontmatter line`);
      return;
    }
    const key = match[1];
    const value = match[2].trim();
    if (!Object.prototype.hasOwnProperty.call(keys, key)) keys[key] = [];
    keys[key].push(value);
    if (!value) {
      issues.push(`line ${lineNo} (${key}): empty scalar`);
      return;
    }
    for (const problem of validateScalarValue(value)) {
      issues.push(`line ${lineNo} (${key}): ${problem}`);
    }
  });
  for (const required of ['name', 'description']) {
    if (!keys[required] || keys[required].length === 0) issues.push(`missing single-line ${required}:`);
    else if (keys[required].length > 1) issues.push(`${required}: appears on more than one line`);
    else if (!keys[required][0]) issues.push(`empty ${required}:`);
  }
  return issues;
}

test('SKILL.md and every skills/*/SKILL.md have strictly valid quoted single-line YAML frontmatter', () => {
  const files = skillFiles();
  assert.ok(files.length >= 4, `root SKILL.md and the companion skills are discovered (got ${files.length})`);
  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file).replace(/\\/g, '/');
    const issues = frontmatterIssues(fs.readFileSync(file, 'utf8'));
    assert.ok(issues.length === 0, `${rel} frontmatter is valid strict YAML: ${issues.join('; ')}`);
  }
});

/* ==========================================================================
   COMPANION SKILL DOCTRINE
   ========================================================================== */

const COMPANION_SKILLS = [
  'skills/maestro-review/SKILL.md',
  'skills/maestro-test/SKILL.md',
  'skills/maestro-setup/SKILL.md',
];

function readSkill(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, ...rel.split('/')), 'utf8');
}

function sectionBody(text, heading) {
  const lines = String(text).split(/\r?\n/);
  const start = lines.findIndex((line) => new RegExp(`^##\\s+${heading}\\s*$`).test(line));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join('\n');
}

function methodStep(text, number) {
  const lines = String(text).split(/\r?\n/);
  const methodIndex = lines.findIndex((line) => /^##\s+Method\s*$/.test(line));
  if (methodIndex < 0) return null;
  let start = -1;
  for (let i = methodIndex + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break;
    if (new RegExp(`^${number}\\.\\s`).test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i])) break;
    if (/^\d+\.\s/.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out.join('\n');
}

test('all three companion skills document tiers, cheapest-capable default, two layers, briefs, fresh context and context economy', () => {
  for (const rel of COMPANION_SKILLS) {
    const raw = readSkill(rel);
    const text = normalize(raw);

    for (const tier of ['light', 'specialized', 'heavy']) {
      assert.match(text, new RegExp(`\\b${tier}\\b`, 'i'), `${rel} names the ${tier} tier`);
    }
    assert.ok(text.includes('delegation-tiers.md'), `${rel} references delegation-tiers.md`);

    assert.match(text, /cheapest[\s\S]{0,140}(?:capable|able to)\b/i, `${rel} states the cheapest-capable default`);
    assert.match(text, /strongest[\s\S]{0,60}by habit/i, `${rel} forbids the strongest model by habit`);

    assert.match(text, /(?:two|2)\s+(?:separate\s+|different\s+|distinct\s+)?layers/i, `${rel} states the two separate layers`);
    assert.match(text, /(?:never|not)[^.]{0,50}(?:add|forward|pass)[^.]{0,50}`?-d/i, `${rel} never adds or forwards -d`);

    assert.ok(text.includes('templates/BRIEF.md'), `${rel} cites templates/BRIEF.md`);
    assert.ok(text.includes('.maestro/session/briefs/'), `${rel} names .maestro/session/briefs/`);
    assert.ok(text.includes('SUBAGENT_WITHOUT_BRIEF'), `${rel} cites the SUBAGENT_WITHOUT_BRIEF hook guard`);
    assert.match(text, /read-only/i, `${rel} keeps briefs/subagents read-only`);

    assert.match(text, /fork_turns:\s*"none"/, `${rel} mandates fork_turns: "none"`);
    assert.match(text, /(?:at most|maximum(?: of)?|max|no more than)\s+20\s+lines?|20-line\s+(?:summary|cap|limit)/i, `${rel} caps the summary at 20 lines`);
    assert.ok(text.includes('Saved by the orchestrator'), `${rel} includes the verbatim-save fallback phrase`);

    const section = sectionBody(raw, 'Context economy');
    assert.ok(section, `${rel} has a "## Context economy" section`);
    const econ = normalize(section);
    assert.ok(econ.includes('context-economy.md'), `${rel} Context economy references context-economy.md`);
    assert.match(econ, /(?:light[\s\S]{0,300}(?:map|read|log)|(?:map|read|log)[\s\S]{0,300}light)/i, `${rel} Context economy delegates mapping/reading/log inspection to light subagents`);
    assert.match(econ, /(?:never|not)\s+(?:paste|load|put|dump)[\s\S]{0,140}(?:large|big|whole)\s+files?|(?:never|not)\s+(?:paste|load|put|dump)[\s\S]{0,140}briefs?/i, `${rel} Context economy forbids pasting large files or briefs into the main context`);
    assert.match(econ, /main\s+(?:agent|context|session)/i, `${rel} Context economy enforces main-agent boundaries`);
    assert.match(econ, /file:line/i, `${rel} Context economy reads file:line pointers`);
    assert.match(econ, /summar/i, `${rel} Context economy reads summaries`);
  }
});

test('maestro-review and maestro-setup delegate mapping to light subagents and deep analysis to specialized subagents', () => {
  const reviewRaw = readSkill('skills/maestro-review/SKILL.md');
  assert.ok(methodStep(reviewRaw, 1), 'maestro-review keeps a numbered Method step 1');
  const reviewStep1 = normalize(methodStep(reviewRaw, 1));
  assert.match(reviewStep1, /\blight\b/i, 'maestro-review Step 1 uses a light subagent');
  assert.match(reviewStep1, /subagent/i, 'maestro-review Step 1 launches a subagent');
  assert.match(reviewStep1, /brief/i, 'maestro-review Step 1 launches with a brief');
  assert.ok(reviewStep1.includes('.maestro/session/briefs/'), 'maestro-review Step 1 brief lives in .maestro/session/briefs/');

  const setupText = normalize(readSkill('skills/maestro-setup/SKILL.md'));
  assert.match(setupText, /(?:light\s+(?:native\s+)?subagents?|native\s+light\s+subagents?|(?:map(?:ping)?|explor)[^;.]{0,180}light)/i, 'maestro-setup delegates mapping/exploration to light subagent(s)');

  for (const rel of ['skills/maestro-review/SKILL.md', 'skills/maestro-setup/SKILL.md']) {
    const text = normalize(readSkill(rel));
    assert.match(text, /(?:specialized[\s\S]{0,220}(?:security|architecture|deep analysis|judgment|judgement|concurrency)|(?:security|architecture|deep analysis|judgment|judgement)[\s\S]{0,220}specialized)/i, `${rel} assigns deep analysis/security/architecture judgment to specialized subagents`);
    assert.match(text, /(?:re-?open|reopen|open)[^.]{0,160}file:line|file:line[^.]{0,160}(?:re-?open|reopen|open)/i, `${rel} has the main agent re-open only cited file:line`);
    assert.match(text, /(?:never|not|without)\s+(?:read|reading|re-?read)[^.]{0,60}(?:whole|entire)\s+(?:tree|trees|repo|repository|codebase|project)|(?:without|never|not)\s+reading\s+(?:the\s+)?(?:whole|entire)\s+(?:tree|trees|codebase|repo)/i, `${rel} forbids reading whole trees`);
    assert.match(text, /(?:never|not|no)[^.]{0,80}(?:edit|modif|writ|refactor|change)[^.]{0,80}product code|No Code Modification/i, `${rel} forbids modifying product code`);
  }
});

test('maestro-test separates light tests (specialized) from heavy tests (heavy) and pins the returned-task contract', () => {
  const raw = readSkill('skills/maestro-test/SKILL.md');
  const text = normalize(raw);

  assert.match(text, /\blight tests?\b/i, 'maestro-test names light tests');
  assert.match(text, /\bheavy tests?\b/i, 'maestro-test names heavy tests');
  assert.match(text, /(?:light tests?[\s\S]{0,260}\bspecialized\b|\bspecialized\b[\s\S]{0,260}light tests?)/i, 'light tests use the specialized tier');
  assert.match(text, /(?:test files only|only (?:the )?test files?)/i, 'light tests are limited to test files only');
  assert.match(text, /light tests?[\s\S]{0,360}(?:test files only|only (?:the )?test files?)[\s\S]{0,240}-d|light tests?[\s\S]{0,360}-d[\s\S]{0,240}(?:test files only|only (?:the )?test files?)/i, 'light tests stay test-files-only even under -d');
  assert.match(text, /(?:heavy tests?[\s\S]{0,320}CLI implementer|CLI implementer[\s\S]{0,320}heavy tests?)/i, 'heavy tests route to the CLI implementer under -d');
  assert.ok(text.includes('maestro task returned'), 'maestro-test records native returns with "maestro task returned"');
  assert.match(text, /`implementer`|implementer\s+field|field[:\s]+`?implementer/i, 'maestro-test requires the contract implementer field');
  assert.match(text, /(?:specialized[\s\S]{0,180}(?:independent reviewer|reviewer|independent)|(?:independent reviewer|reviewer)[\s\S]{0,180}specialized)/i, 'maestro-test uses a specialized independent reviewer');
});

/* ==========================================================================
   LIGHTWEIGHT DOM + VM HARNESS FOR THE WEB CLIENT
   ========================================================================== */

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  mdash: '\u2014', ndash: '\u2013', middot: '\u00b7', rarr: '\u2192',
  uarr: '\u2191', darr: '\u2193', larr: '\u2190', times: '\u00d7',
  hellip: '\u2026', laquo: '\u00ab', raquo: '\u00bb',
};

function decodeEntities(value) {
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, body) => {
    if (body[0] === '#') {
      const code = body[1].toLowerCase() === 'x'
        ? Number.parseInt(body.slice(2), 16)
        : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    const key = body.toLowerCase();
    return Object.prototype.hasOwnProperty.call(ENTITIES, key) ? ENTITIES[key] : match;
  });
}

function splitSelector(selector) {
  const parts = [];
  let current = '';
  let depth = 0;
  for (let i = 0; i < selector.length; i += 1) {
    const ch = selector[i];
    if (ch === '[') depth += 1;
    else if (ch === ']') depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (current) {
        parts.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function matchesSimple(el, selector) {
  if (!el || !el.tagName) return false;
  let i = 0;
  const tagMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(selector);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    i = tagMatch[0].length;
  }
  while (i < selector.length) {
    const ch = selector[i];
    if (ch === '#') {
      const match = /^[^\s.#\[]+/.exec(selector.slice(i + 1));
      if (!match) return false;
      if (el.id !== match[0]) return false;
      i += 1 + match[0].length;
    } else if (ch === '.') {
      const match = /^[^\s.#\[]+/.exec(selector.slice(i + 1));
      if (!match) return false;
      if (!el.classList.contains(match[0])) return false;
      i += 1 + match[0].length;
    } else if (ch === '[') {
      const end = selector.indexOf(']', i);
      if (end < 0) return false;
      const body = selector.slice(i + 1, end).trim();
      const attrMatch = /^([a-zA-Z0-9_:-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?$/.exec(body);
      if (!attrMatch) return false;
      const name = attrMatch[1].toLowerCase();
      const wanted = attrMatch[2] !== undefined ? attrMatch[2] : attrMatch[3] !== undefined ? attrMatch[3] : attrMatch[4];
      if (!Object.prototype.hasOwnProperty.call(el.attrs, name)) return false;
      if (wanted !== undefined && el.attrs[name] !== wanted) return false;
      i = end + 1;
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelector(el, selector) {
  const parts = splitSelector(String(selector || '').trim());
  if (!parts.length) return false;
  if (!matchesSimple(el, parts[parts.length - 1])) return false;
  let cursor = el.parentNode;
  for (let p = parts.length - 2; p >= 0; p -= 1) {
    let found = false;
    while (cursor && cursor.tagName) {
      if (matchesSimple(cursor, parts[p])) {
        found = true;
        cursor = cursor.parentNode;
        break;
      }
      cursor = cursor.parentNode;
    }
    if (!found) return false;
  }
  return true;
}

function createMonitorHarness(initialSnapshot) {
  const BASE_TIME = Date.UTC(2026, 11, 1, 10, 0, 0);
  let clockNow = 0;
  let nextTimerId = 1;
  const timers = [];
  let currentSnapshot = initialSnapshot;

  function scheduleTimer(fn, ms, repeat) {
    const rawDelay = Number(ms);
    const delay = Number.isFinite(rawDelay) ? Math.max(0, rawDelay) : 0;
    const id = nextTimerId;
    nextTimerId += 1;
    timers.push({ id, fn, time: clockNow + delay, interval: repeat ? Math.max(1, delay) : null });
    return id;
  }

  function clearTimer(id) {
    for (let i = timers.length - 1; i >= 0; i -= 1) {
      if (timers[i].id === id) timers.splice(i, 1);
    }
  }

  function advance(ms) {
    const target = clockNow + Number(ms || 0);
    let guard = 0;
    while (guard < 10000) {
      guard += 1;
      let index = -1;
      for (let i = 0; i < timers.length; i += 1) {
        const timer = timers[i];
        if (timer.time > target) continue;
        if (index < 0 || timer.time < timers[index].time || (timer.time === timers[index].time && timer.id < timers[index].id)) {
          index = i;
        }
      }
      if (index < 0) break;
      const timer = timers[index];
      clockNow = Math.max(clockNow, timer.time);
      if (timer.interval != null) timer.time = clockNow + timer.interval;
      else timers.splice(index, 1);
      timer.fn();
    }
    clockNow = Math.max(clockNow, target);
    return clockNow;
  }

  const listeners = new Map();
  function addListener(type, fn) {
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push(fn);
  }
  function dispatch(type, event) {
    const list = (listeners.get(type) || []).slice();
    for (const fn of list) fn(event);
  }

  class ClassList {
    constructor(el) {
      this.el = el;
    }
    _names() {
      return String(this.el.attrs.class || '').split(/\s+/).filter(Boolean);
    }
    _set(names) {
      if (names.length) this.el.attrs.class = names.join(' ');
      else delete this.el.attrs.class;
    }
    add(...names) {
      const list = this._names();
      for (const name of names) if (list.indexOf(name) < 0) list.push(name);
      this._set(list);
    }
    remove(...names) {
      this._set(this._names().filter((name) => names.indexOf(name) < 0));
    }
    contains(name) {
      return this._names().indexOf(String(name)) >= 0;
    }
    toggle(name, force) {
      const has = this.contains(name);
      const want = force === undefined ? !has : !!force;
      if (want && !has) this.add(name);
      if (!want && has) this.remove(name);
      return want;
    }
  }

  class Element {
    constructor(tag) {
      this.tagName = String(tag).toUpperCase();
      this.nodeName = this.tagName;
      this.attrs = {};
      this.children = [];
      this.parentNode = null;
      this.style = {};
      this.scrollTop = 0;
      this.scrollLeft = 0;
      this.value = '';
      this.selectionStart = 0;
      this.selectionEnd = 0;
      this.disabled = false;
      this._innerHTML = '';
      this._innerHTMLWrites = 0;
      this._doc = null;
      this.classList = new ClassList(this);
    }
    get id() {
      return this.attrs.id || '';
    }
    get className() {
      return this.attrs.class || '';
    }
    set className(value) {
      this.attrs.class = String(value);
    }
    getAttribute(name) {
      const key = String(name).toLowerCase();
      return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null;
    }
    setAttribute(name, value) {
      this.attrs[String(name).toLowerCase()] = String(value);
    }
    removeAttribute(name) {
      delete this.attrs[String(name).toLowerCase()];
    }
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, String(name).toLowerCase());
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(html) {
      this._innerHTMLWrites += 1;
      this._innerHTML = String(html == null ? '' : html);
      if (this._doc && typeof this._doc._onInnerHTML === 'function') this._doc._onInnerHTML(this);
      this.children = parseHTML(this._innerHTML, this._doc, this);
    }
    get textContent() {
      let out = '';
      for (const child of this.children) {
        out += typeof child === 'string' ? child : child.textContent;
      }
      return out;
    }
    set textContent(value) {
      this.children = value == null || value === '' ? [] : [String(value)];
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (typeof child === 'string') continue;
          if (matchesSelector(child, selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      const list = this.querySelectorAll(selector);
      return list.length ? list[0] : null;
    }
    closest(selector) {
      let cursor = this;
      while (cursor && cursor.tagName) {
        if (matchesSelector(cursor, selector)) return cursor;
        cursor = cursor.parentNode;
      }
      return null;
    }
    addEventListener(type, fn) {
      addListener(type, fn);
    }
    removeEventListener() {}
    focus() {
      if (this._doc) this._doc.activeElement = this;
    }
    blur() {
      if (this._doc && this._doc.activeElement === this) this._doc.activeElement = null;
    }
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
    scrollIntoView() {}
  }

  function parseHTML(html, doc, rootEl) {
    const sentinel = { children: [], isRoot: true };
    const stack = [sentinel];
    const push = (node) => {
      const top = stack[stack.length - 1];
      top.children.push(node);
      if (typeof node !== 'string') node.parentNode = top.isRoot ? (rootEl || null) : top;
    };
    let i = 0;
    while (i < html.length) {
      const lt = html.indexOf('<', i);
      if (lt < 0) {
        if (i < html.length) push(decodeEntities(html.slice(i)));
        break;
      }
      if (lt > i) push(decodeEntities(html.slice(i, lt)));
      if (html.startsWith('<!--', lt)) {
        const endComment = html.indexOf('-->', lt + 4);
        i = endComment < 0 ? html.length : endComment + 3;
        continue;
      }
      if (html[lt + 1] === '/') {
        let k = lt + 2;
        while (k < html.length && /\s/.test(html[k])) k += 1;
        let closeName = '';
        while (k < html.length && /[a-zA-Z0-9:-]/.test(html[k])) {
          closeName += html[k];
          k += 1;
        }
        while (k < html.length && html[k] !== '>') k += 1;
        if (closeName) {
          const wanted = closeName.toLowerCase();
          for (let s = stack.length - 1; s >= 1; s -= 1) {
            if (stack[s].tagName.toLowerCase() === wanted) {
              stack.length = s;
              break;
            }
          }
        }
        i = k < html.length ? k + 1 : html.length;
        continue;
      }
      if (html[lt + 1] === '!' || html[lt + 1] === '?') {
        const endDecl = html.indexOf('>', lt);
        i = endDecl < 0 ? html.length : endDecl + 1;
        continue;
      }
      let j = lt + 1;
      let name = '';
      while (j < html.length && /[a-zA-Z0-9:-]/.test(html[j])) {
        name += html[j];
        j += 1;
      }
      if (!name) {
        push('<');
        i = lt + 1;
        continue;
      }
      const attrs = {};
      let selfClose = false;
      while (j < html.length) {
        while (j < html.length && /\s/.test(html[j])) j += 1;
        if (j >= html.length) break;
        if (html[j] === '>') {
          j += 1;
          break;
        }
        if (html[j] === '/' && html[j + 1] === '>') {
          selfClose = true;
          j += 2;
          break;
        }
        let attrName = '';
        while (j < html.length && !/[\s=>/]/.test(html[j])) {
          attrName += html[j];
          j += 1;
        }
        if (!attrName) {
          j += 1;
          continue;
        }
        while (j < html.length && /\s/.test(html[j])) j += 1;
        let attrValue = '';
        if (html[j] === '=') {
          j += 1;
          while (j < html.length && /\s/.test(html[j])) j += 1;
          if (html[j] === '"' || html[j] === "'") {
            const quote = html[j];
            j += 1;
            const endQuote = html.indexOf(quote, j);
            if (endQuote < 0) {
              attrValue = html.slice(j);
              j = html.length;
            } else {
              attrValue = html.slice(j, endQuote);
              j = endQuote + 1;
            }
          } else {
            while (j < html.length && !/[\s>]/.test(html[j])) {
              attrValue += html[j];
              j += 1;
            }
          }
        }
        attrs[attrName.toLowerCase()] = decodeEntities(attrValue);
      }
      const el = doc.createElement(name);
      el.attrs = attrs;
      if (Object.prototype.hasOwnProperty.call(attrs, 'disabled')) el.disabled = true;
      push(el);
      if (!VOID_TAGS.has(name.toLowerCase()) && !selfClose) stack.push(el);
      i = j;
    }
    return sentinel.children;
  }

  const document = {
    documentElement: null,
    body: null,
    activeElement: null,
    createElement(tag) {
      const el = new Element(tag);
      el._doc = document;
      return el;
    },
    getElementById(id) {
      return document.documentElement.querySelector(`#${String(id)}`);
    },
    querySelector(selector) {
      return document.documentElement.querySelector(selector);
    },
    querySelectorAll(selector) {
      return document.documentElement.querySelectorAll(selector);
    },
    addEventListener(type, fn) {
      addListener(type, fn);
    },
    removeEventListener() {},
    _onInnerHTML: null,
  };

  const htmlEl = document.createElement('html');
  const headEl = document.createElement('head');
  const bodyEl = document.createElement('body');
  htmlEl.children = [headEl, bodyEl];
  headEl.parentNode = htmlEl;
  bodyEl.parentNode = htmlEl;
  const metaEl = document.createElement('meta');
  metaEl.attrs.name = 'maestro-interval';
  metaEl.attrs.content = '1000';
  headEl.children.push(metaEl);
  metaEl.parentNode = headEl;
  const appEl = document.createElement('div');
  appEl.attrs.id = 'app';
  appEl.attrs.class = 'shell';
  const toastEl = document.createElement('div');
  toastEl.attrs.id = 'toast';
  toastEl.attrs.class = 'toast';
  const overlayEl = document.createElement('div');
  overlayEl.attrs.id = 'overlay-root';
  bodyEl.children.push(appEl, toastEl, overlayEl);
  appEl.parentNode = bodyEl;
  toastEl.parentNode = bodyEl;
  overlayEl.parentNode = bodyEl;
  document.documentElement = htmlEl;
  document.body = bodyEl;

  const window = {
    document,
    scrollX: 0,
    scrollY: 0,
    addEventListener(type, fn) {
      addListener(type, fn);
    },
    removeEventListener() {},
    scrollTo(x, y) {
      if (x && typeof x === 'object') {
        if (x.left != null) window.scrollX = Number(x.left) || 0;
        if (x.top != null) window.scrollY = Number(x.top) || 0;
      } else {
        window.scrollX = Number(x) || 0;
        window.scrollY = Number(y) || 0;
      }
    },
    setInterval(fn, ms) {
      return scheduleTimer(fn, ms, true);
    },
    clearInterval(id) {
      clearTimer(id);
    },
    setTimeout(fn, ms) {
      return scheduleTimer(fn, ms, false);
    },
    clearTimeout(id) {
      clearTimer(id);
    },
    requestAnimationFrame(fn) {
      return scheduleTimer(() => fn(BASE_TIME + clockNow), 16, false);
    },
    cancelAnimationFrame(id) {
      clearTimer(id);
    },
    performance: null,
  };
  Object.defineProperty(window, 'pageXOffset', { get() { return window.scrollX; } });
  Object.defineProperty(window, 'pageYOffset', { get() { return window.scrollY; } });
  const performanceStub = { now: () => clockNow };
  window.performance = performanceStub;

  // Replacing the shell or the viewport DOM resets the real browser scroll
  // offsets; scrolled containers are re-created by the parser at 0.
  document._onInnerHTML = function onInnerHTML(el) {
    if (el && (el.attrs.id === 'app' || el.attrs.id === 'viewport')) {
      window.scrollX = 0;
      window.scrollY = 0;
    }
  };

  function fetch(url) {
    const snapshot = JSON.parse(JSON.stringify(currentSnapshot));
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(snapshot),
    });
  }

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(BASE_TIME + clockNow);
      else super(...args);
    }
    static now() {
      return BASE_TIME + clockNow;
    }
  }

  const sandbox = {
    document,
    window,
    fetch,
    Date: FakeDate,
    console,
    performance: performanceStub,
    setTimeout: (fn, ms) => scheduleTimer(fn, ms, false),
    clearTimeout: clearTimer,
    setInterval: (fn, ms) => scheduleTimer(fn, ms, true),
    clearInterval: clearTimer,
    requestAnimationFrame: (fn) => scheduleTimer(() => fn(BASE_TIME + clockNow), 16, false),
    cancelAnimationFrame: clearTimer,
  };
  const context = vm.createContext(sandbox);
  vm.runInContext(client, context, { filename: 'lib/monitor/web-ui.js#client' });

  async function flush() {
    for (let i = 0; i < 40; i += 1) await Promise.resolve();
  }

  return {
    document,
    window,
    advance,
    flush,
    setSnapshot(snap) {
      currentSnapshot = snap;
    },
    getSnapshot() {
      return currentSnapshot;
    },
    now() {
      return clockNow;
    },
    click(el) {
      dispatch('click', { type: 'click', target: el, preventDefault() {}, stopPropagation() {} });
    },
    dblclick(el) {
      dispatch('dblclick', { type: 'dblclick', target: el, preventDefault() {}, stopPropagation() {} });
    },
    keydown(key, extra) {
      const event = Object.assign({
        type: 'keydown',
        key,
        code: '',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        target: null,
        preventDefault() {},
        stopPropagation() {},
      }, extra || {});
      dispatch('keydown', event);
    },
    scroll() {
      const event = {
        type: 'scroll',
        target: window,
        currentTarget: window,
        preventDefault() {},
        stopPropagation() {},
      };
      dispatch('scroll', event);
    },
  };
}

/* ==========================================================================
   SNAPSHOT FIXTURE
   ========================================================================== */

function baseSnapshot() {
  return {
    version: 'maestro-monitor.v1',
    generatedAt: '2026-12-01T10:00:10.000Z',
    root: 'C:/project',
    state: 'executing',
    host: 'kimi',
    hostSource: 'env',
    delegation: 'native',
    plan: { status: 'frozen', revision: 'r1', path: '.maestro/project/PLAN.md', text: '' },
    architecture: {
      configured: true,
      status: 'active',
      mode: 'greenfield',
      version: '1.0.0',
      policy: 'advisory',
      protection: true,
      path: '.maestro/setup',
      pending_adrs: [],
    },
    phases: [
      {
        id: '01',
        title: 'Foundation',
        status: 'in_progress',
        file: '.maestro/project/phases/PHASE-01.md',
        objective: 'Lay the foundation.',
        scope: ['src/app.js'],
        outOfScope: [],
        verification: ['node --test'],
        acceptanceTests: ['tests/a.test.js'],
        ownedFiles: ['src/app.js'],
        atomicTasks: ['t1'],
        evidence: [],
      },
    ],
    tasks: [
      {
        id: 't1',
        phase: '01',
        status: 'running',
        implementer: 'kimi',
        objective: 'Build the feature',
        context: 'Fixture task',
        scope: ['src/app.js'],
        constraints: [],
        assumptions: [],
        verification: ['node --test'],
        expectedOutput: 'code',
        completionCriteria: ['node --test'],
        outOfScope: [],
      },
    ],
    agents: [
      {
        id: 'a1',
        actor: 'subagent:a1',
        type: 'agent',
        engine: 'kimi',
        status: 'running',
        taskId: 't1',
        phase: '01',
        source: 'hook',
        model: 'test-model',
        host: 'kimi',
        startedAt: '2026-12-01T10:00:00.000Z',
        elapsedMs: 12000,
        active: true,
        lastActionAt: '2026-12-01T10:00:09.000Z',
        lastStage: 'editing src/app.js',
        lastTool: { tool: 'Write', path: 'src/app.js' },
        run: null,
        exit: null,
      },
    ],
    runs: [],
    activity: [
      {
        ts: '2026-12-01T10:00:03.000Z', actor: 'subagent:a1', tool: 'Write',
        paths: ['src/app.js'], ok: true, kind: 'edit', stage: 'edit', source: 'hook', live: false,
      },
      {
        ts: '2026-12-01T10:00:02.000Z', actor: 'subagent:a1', tool: 'Edit',
        paths: ['src/app.js'], ok: true, kind: 'edit', stage: 'edit', source: 'hook', live: false,
      },
      {
        ts: '2026-12-01T10:00:01.000Z', actor: 'subagent:a1', tool: 'Read',
        paths: ['src/app.js'], ok: true, kind: 'tool', stage: 'read', source: 'hook', live: false,
      },
    ],
    files: [
      {
        path: 'src/app.js',
        actor: 'subagent:a1',
        tool: 'Write',
        ts: '2026-12-01T10:00:03.000Z',
        ok: true,
        edits: 1,
        history: [{ ts: '2026-12-01T10:00:03.000Z', actor: 'subagent:a1', tool: 'Write', ok: true }],
      },
    ],
    warnings: [],
    session: { startedAt: '2026-12-01T10:00:00.000Z', closed: false },
    latestTransition: { from: 'plan_frozen', to: 'executing', ts: '2026-12-01T10:00:04.000Z', actor: 'owner' },
  };
}

function cloneSnapshot(snapshot) {
  return JSON.parse(JSON.stringify(snapshot));
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

function expectedDateTime(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function expectedTime(ts) {
  const d = new Date(ts);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

function clockText(doc) {
  const parts = [];
  const top = doc.querySelector('[data-testid="live-clock"]') || doc.querySelector('[data-clock]');
  if (top) parts.push(top.textContent);
  const clock = doc.querySelector('[data-clock]');
  if (clock) parts.push(clock.textContent);
  const footerClock = doc.querySelector('[data-footer-clock]');
  if (footerClock) parts.push(footerClock.textContent);
  const hint = doc.querySelector('.keyhints');
  if (hint) parts.push(hint.textContent);
  return parts.join(' | ');
}

async function bootMonitor(snapshot) {
  const harness = createMonitorHarness(snapshot);
  await harness.flush();
  return harness;
}

/* ==========================================================================
   WEB MONITOR BEHAVIOR
   ========================================================================== */

test('an unchanged snapshot poll with a ticking generatedAt updates the clock in place without rewriting the shell or resetting scroll', async () => {
  const snap1 = baseSnapshot();
  const harness = await bootMonitor(snap1);
  const doc = harness.document;

  const app = doc.getElementById('app');
  const viewport = doc.getElementById('viewport');
  const overlayRoot = doc.getElementById('overlay-root');
  const workersScroll = doc.querySelector('[data-scroll="overview-workers"]');
  const feed = doc.querySelector('[data-scroll="overview-events"]');
  assert.ok(app && viewport && overlayRoot && workersScroll && feed, 'the overview and its scroll containers are mounted');

  const openBtn = doc.querySelector('[data-open-type="agent"]');
  assert.ok(openBtn, 'the overview exposes an open-record button for the selected agent');
  harness.click(openBtn);
  const modalBody = doc.querySelector('.modal-body');
  assert.ok(modalBody, 'the agent record modal is open');

  harness.window.scrollX = 12;
  harness.window.scrollY = 240;
  viewport.scrollTop = 150;
  workersScroll.scrollTop = 130;
  feed.scrollTop = 180;
  modalBody.scrollTop = 120;

  const beforeClock = clockText(doc);
  const appWrites = app._innerHTMLWrites;
  const viewportWrites = viewport._innerHTMLWrites;
  const overlayWrites = overlayRoot._innerHTMLWrites;

  const next = cloneSnapshot(snap1);
  next.generatedAt = '2026-12-01T10:00:11.000Z';
  harness.setSnapshot(next);
  harness.advance(1000);
  await harness.flush();

  assert.strictEqual(app._innerHTMLWrites, appWrites, '#app.innerHTML is not rewritten on an unchanged poll');
  assert.strictEqual(viewport._innerHTMLWrites, viewportWrites, '#viewport.innerHTML is not rewritten on an unchanged poll');
  assert.strictEqual(overlayRoot._innerHTMLWrites, overlayWrites, '#overlay-root.innerHTML is not rewritten on an unchanged poll');

  assert.strictEqual(harness.window.scrollY, 240, 'window.scrollY survives an unchanged poll');
  assert.strictEqual(harness.window.scrollX, 12, 'window.scrollX survives an unchanged poll');
  assert.strictEqual(doc.getElementById('viewport').scrollTop, 150, 'the viewport scrollTop survives an unchanged poll');
  assert.strictEqual(doc.querySelector('[data-scroll="overview-workers"]').scrollTop, 130, 'the agents table scrollTop survives an unchanged poll');
  assert.strictEqual(doc.querySelector('[data-scroll="overview-events"]').scrollTop, 180, 'the feed scrollTop survives an unchanged poll');
  assert.strictEqual(doc.querySelector('.modal-body').scrollTop, 120, 'the modal body scrollTop survives an unchanged poll');

  const afterClock = clockText(doc);
  assert.notStrictEqual(afterClock, beforeClock, 'the clock text updates when generatedAt ticks');
  assert.ok(
    afterClock.includes(expectedDateTime(next.generatedAt)) || afterClock.includes(expectedTime(next.generatedAt)),
    `the clock text reflects the new generatedAt (${afterClock})`,
  );
});

test('a poll whose non-activity data changes preserves every persistent scroll offset and never forces the feed to 0', async () => {
  const snap1 = baseSnapshot();
  const harness = await bootMonitor(snap1);
  const doc = harness.document;

  const viewport = doc.getElementById('viewport');
  const workersScroll = doc.querySelector('[data-scroll="overview-workers"]');
  const feed = doc.querySelector('[data-scroll="overview-events"]');
  assert.ok(viewport && workersScroll && feed, 'the overview and its scroll containers are mounted');

  const openBtn = doc.querySelector('[data-open-type="agent"]');
  assert.ok(openBtn, 'the overview exposes an open-record button for the selected agent');
  harness.click(openBtn);
  const modalBody = doc.querySelector('.modal-body');
  assert.ok(modalBody, 'the agent record modal is open');

  harness.window.scrollX = 8;
  harness.window.scrollY = 240;
  viewport.scrollTop = 150;
  workersScroll.scrollTop = 120;
  workersScroll.scrollLeft = 75;
  feed.scrollTop = 160;
  modalBody.scrollTop = 90;

  const next = cloneSnapshot(snap1);
  next.generatedAt = '2026-12-01T10:00:12.000Z';
  next.agents[0].status = 'idle';
  next.agents[0].active = false;
  next.agents[0].lastTool = { tool: 'Read', path: 'src/app.js' };
  next.tasks[0].status = 'done';
  harness.setSnapshot(next);
  harness.advance(1000);
  await harness.flush();

  const row = doc.querySelector('[data-row-id="a1"]');
  assert.ok(row, 'the agent row is still rendered');
  assert.ok(/IDLE/.test(row.textContent), `the changed agent state is rendered (${row.textContent})`);
  const modalAfter = doc.querySelector('.modal-body');
  assert.ok(modalAfter && /IDLE/.test(modalAfter.textContent), 'the open modal re-rendered with the changed data');

  assert.strictEqual(harness.window.scrollY, 240, 'window.scrollY is preserved across a data patch');
  assert.strictEqual(harness.window.scrollX, 8, 'window.scrollX is preserved across a data patch');
  assert.strictEqual(doc.getElementById('viewport').scrollTop, 150, 'the viewport scrollTop is preserved across a data patch');
  assert.strictEqual(doc.querySelector('[data-scroll="overview-workers"]').scrollTop, 120, 'the agents table scrollTop is preserved across a data patch');
  assert.strictEqual(doc.querySelector('[data-scroll="overview-workers"]').scrollLeft, 75, 'the .table-wrap scrollLeft is preserved across a data patch');
  assert.strictEqual(doc.querySelector('[data-scroll="overview-events"]').scrollTop, 160, 'the feed scrollTop is not forced to 0 on a non-activity change');
  assert.strictEqual(doc.querySelector('.modal-body').scrollTop, 90, 'the modal body scrollTop is preserved across a data patch');
});

test('new activity does not yank a scrolled-down feed to 0, and keeps the feed at 0 when following at the top', async () => {
  const scrolledSnap = baseSnapshot();
  const scrolled = await bootMonitor(scrolledSnap);
  const scrolledFeed = scrolled.document.querySelector('[data-scroll="overview-events"]');
  assert.ok(scrolledFeed, 'the feed is mounted');
  scrolledFeed.scrollTop = 180;
  const scrolledNext = cloneSnapshot(scrolledSnap);
  scrolledNext.generatedAt = '2026-12-01T10:00:13.000Z';
  scrolledNext.activity.unshift({
    ts: '2026-12-01T10:00:04.000Z', actor: 'subagent:a1', tool: 'NEW-ACTIVITY-TOOL',
    paths: ['src/new.js'], ok: true, kind: 'edit', stage: 'edit', source: 'hook', live: false,
  });
  scrolled.setSnapshot(scrolledNext);
  scrolled.advance(1000);
  await scrolled.flush();
  const scrolledAfter = scrolled.document.querySelector('[data-scroll="overview-events"]');
  assert.ok(scrolledAfter, 'the feed is still mounted');
  assert.notStrictEqual(scrolledAfter.scrollTop, 0, 'a new activity item does not yank a scrolled-down feed back to 0');
  assert.ok(scrolled.document.getElementById('app').textContent.includes('NEW-ACTIVITY-TOOL'), 'the new activity is rendered');

  const topSnap = baseSnapshot();
  const top = await bootMonitor(topSnap);
  const topFeed = top.document.querySelector('[data-scroll="overview-events"]');
  assert.ok(topFeed, 'the feed is mounted');
  topFeed.scrollTop = 0;
  const topNext = cloneSnapshot(topSnap);
  topNext.generatedAt = '2026-12-01T10:00:14.000Z';
  topNext.activity.unshift({
    ts: '2026-12-01T10:00:04.000Z', actor: 'subagent:a1', tool: 'FOLLOW-TOP-TOOL',
    paths: ['src/top.js'], ok: true, kind: 'edit', stage: 'edit', source: 'hook', live: false,
  });
  top.setSnapshot(topNext);
  top.advance(1000);
  await top.flush();
  const topAfter = top.document.querySelector('[data-scroll="overview-events"]');
  assert.ok(topAfter, 'the feed is still mounted');
  assert.strictEqual(topAfter.scrollTop, 0, 'with follow on and the feed at the top, new activity keeps it at 0');
  assert.ok(top.document.getElementById('app').textContent.includes('FOLLOW-TOP-TOOL'), 'the new activity is rendered');
});

test('an active scroll event defers the poll DOM patch briefly until the scroll settles', async () => {
  const snap1 = baseSnapshot();
  const harness = await bootMonitor(snap1);
  const doc = harness.document;

  const next = cloneSnapshot(snap1);
  next.generatedAt = '2026-12-01T10:00:15.000Z';
  next.activity.unshift({
    ts: '2026-12-01T10:00:05.000Z', actor: 'subagent:a1', tool: 'DEFERRED-PATCH-TOOL',
    paths: ['src/deferred.js'], ok: true, kind: 'edit', stage: 'edit', source: 'hook', live: false,
  });
  harness.setSnapshot(next);

  harness.advance(999);
  harness.scroll();
  harness.advance(1);
  await harness.flush();

  const appNow = doc.getElementById('app');
  assert.ok(!appNow.textContent.includes('DEFERRED-PATCH-TOOL'), 'the DOM patch is deferred while a scroll event is active');

  harness.advance(800);
  await harness.flush();

  const appLater = doc.getElementById('app');
  assert.ok(appLater.textContent.includes('DEFERRED-PATCH-TOOL'), 'the deferred patch is applied once the scroll settles');
});
