'use strict';

// The layout of the monitor: the header, the navigation, the content and
// the footer of a frame, and the hit boxes of everything that can be
// clicked.
//
// A hit box is always computed from the rows that are really on the screen:
// the same spans, the same clipping and the same columns. A click can
// therefore never reach a row that was cut, that was scrolled away or that
// was never drawn.
//
// Every row of a column is padded to the width of that column: the divider
// is always on the same column, whatever the width of the text is, and the
// last cell of the terminal is never written.

const cells = require('./cells.js');
const safe = require('./safe.js');
const terminal = require('./terminal.js');
const views = require('./views.js');

// Below this width the two panes do not fit side by side: the list takes
// the whole width and the details open on top of it.
const SPLIT_MIN_COLS = 72;

// The divider between the two panes. It takes three cells: a space, the
// rule and a space.
const DIVIDER = ' │ ';
const DIVIDER_WIDTH = 3;

const DONE_STATES = ['accepted', 'complete', 'completed', 'done', 'finished', 'merged'];
const ACTIVE_STATES = ['in_progress', 'active', 'running', 'executing'];

// The escape sequence of a style, or nothing when the color is off.
function paint(spans, color) {
  return spans.map((span) => ({
    text: span.text,
    style: span.style ? terminal.style(span.style, color) : '',
  }));
}

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

// The cells a list of spans takes.
function totalWidth(spans) {
  return spans.reduce((sum, span) => sum + cells.stringWidth(span.text), 0);
}

// Keeps the leading segments that fit in `width` cells.
function fitSegments(segments, width) {
  const out = [];
  let used = 0;
  for (const segment of segments) {
    const w = cells.stringWidth(segment.text);
    if (used + w > width) break;
    out.push(segment);
    used += w;
  }
  return out;
}

// Pads a row to exactly `width` cells, or cuts it when it is too long.
function padSpans(spans, width) {
  const limit = Math.max(0, width);
  const used = totalWidth(spans);
  if (used >= limit) return cells.clipSpans(spans, limit);
  return [...spans, { text: ' '.repeat(limit - used), style: '' }];
}

// The counts of the phases.
function phaseCounts(phases) {
  const counts = { done: 0, active: 0, pending: 0 };
  for (const phase of phases) {
    const status = String(phase.status || '').toLowerCase();
    if (DONE_STATES.includes(status)) counts.done += 1;
    else if (ACTIVE_STATES.includes(status)) counts.active += 1;
    else counts.pending += 1;
  }
  return counts;
}

// Lays the segments of the first row of the header out. The wide separator
// is used when the row fits; otherwise the narrow one is used and the
// project name is shortened before anything is dropped.
function fitHeader(segments, width, flexibleIndex) {
  if (totalWidth(segments) <= width) return segments;
  const narrow = segments.map((segment) => ({
    ...segment,
    text: segment.text.replace(/ {2}· {2}/g, ' · '),
  }));
  if (totalWidth(narrow) <= width) return narrow;
  const others = totalWidth(narrow.filter((_, index) => index !== flexibleIndex));
  const budget = width - others;
  if (budget >= 6) {
    const flexible = narrow[flexibleIndex];
    narrow[flexibleIndex] = {
      ...flexible,
      text: `  ${cells.truncate(flexible.text.trim(), budget - 2)}`,
    };
    return narrow;
  }
  return narrow.filter((_, index) => index !== flexibleIndex);
}

// Lays the segments of the second row of the header out. The pieces before
// the indicator are dropped one by one: the freshness of the picture and
// the indicator of the refresh are never lost.
function fitStatus(full, compact, width) {
  if (totalWidth(full) <= width) return full;
  const narrow = compact.map((segment) => ({
    ...segment,
    text: segment.text.replace(/ {2}· {2}/g, ' · '),
  }));
  if (totalWidth(narrow) <= width) return narrow;
  let list = narrow.slice();
  while (list.length > 1 && totalWidth(list) > width) {
    list.splice(list.length - 2, 1);
  }
  return list;
}

// The header: the title, the project, the state, the host and the
// delegation, then the counts, the phases, the plan, the freshness and the
// indicator of the refresh.
function headerRows(snapshot, state, cols, color) {
  const rows = [];
  const agents = snapshot && Array.isArray(snapshot.agents) ? snapshot.agents : [];
  const phases = snapshot && Array.isArray(snapshot.phases) ? snapshot.phases : [];
  const counts = phaseCounts(phases);
  const liveAgents = agents.filter((agent) => agent.active && !views.isDelegate(agent)).length;
  const liveDelegates = agents.filter((agent) => agent.active && views.isDelegate(agent)).length;
  const project = snapshot ? views.projectName(snapshot.root) : 'project';
  const stateText = snapshot ? views.orDash(snapshot.state) : 'unknown';
  const host = snapshot && snapshot.host ? snapshot.host : 'unknown';
  const hostSource = snapshot && snapshot.hostSource ? snapshot.hostSource : null;
  const hostLabel = hostSource && hostSource !== '.maestro/session/current.json'
    ? `${host} (last event)`
    : host;
  const delegation = snapshot ? views.orDash(snapshot.delegation) : 'unknown';
  const architecture = snapshot && snapshot.architecture && typeof snapshot.architecture === 'object'
    ? snapshot.architecture
    : null;
  const archText = architecture && architecture.configured
    ? `ARCH ${views.orDash(architecture.status || architecture.mode || 'configured')}`
    : 'ARCH not configured';

  const title = { text: ' MAESTRO MONITOR', style: 'title' };
  const flexible = { text: `  ${project}`, style: 'bold' };
  const tail = [
    { text: `  ·  state ${stateText}`, style: 'muted' },
    { text: `  ·  host ${hostLabel}`, style: 'muted' },
    { text: `  ·  delegation ${delegation}`, style: 'muted' },
  ];
  rows.push(paint(fitHeader([title, flexible, ...tail], cols - 1, 1), color));

  const badge = state.paused
    ? { text: '  PAUSED', style: 'amberBold' }
    : { text: '  LIVE', style: 'mintBold' };
  const indicator = state.paused
    ? { text: ' · paused', style: 'amberBold' }
    : { text: ` · refresh ${['|', '/', '-', '\\'][state.spin % 4]}`, style: 'cyan' };
  const clock = state.updatedAt ? views.clockOf(new Date(state.updatedAt).toISOString()) : '--:--:--';
  const planStatus = snapshot && snapshot.plan ? views.orDash(snapshot.plan.status) : 'unknown';
  const follow = state.follow ? 'FOLLOW on' : 'FOLLOW off';
  const full = [
    { text: ` AGENTS ${liveAgents}`, style: 'mint' },
    { text: ` CLI DELEGATES ${liveDelegates}`, style: 'lav' },
    { text: ` ${archText}`, style: 'cyan' },
    { text: ` · phases ${counts.done}/${phases.length}`, style: 'muted' },
    { text: ` · plan ${planStatus}`, style: 'muted' },
    { text: ` · ${follow}`, style: 'gold' },
    { text: ` · ${clock}`, style: 'muted' },
    badge,
    indicator,
  ];
  const compact = [
    { text: ` AGENTS ${liveAgents}`, style: 'mint' },
    { text: ` CLI ${liveDelegates}`, style: 'lav' },
    { text: ` · ${clock}`, style: 'muted' },
    badge,
    indicator,
  ];
  rows.push(paint(fitStatus(full, compact, cols - 1), color));

  // The failure and the warnings of the read model are never hidden: they
  // are the reason the picture on the screen may be wrong.
  if (state.error) {
    const message = safe.stripControl(String(state.error)).replace(/\s+/g, ' ').trim();
    rows.push(paint([
      { text: ` READ ERROR ${cells.truncate(message, Math.max(8, cols - 13))}`, style: 'accent' },
    ], color));
  }
  const warnings = snapshot && Array.isArray(snapshot.warnings) ? snapshot.warnings : [];
  if (warnings.length) {
    const first = safe.stripControl(String(warnings[0] || '')).replace(/\s+/g, ' ').trim();
    rows.push(paint([
      { text: ` WARN ${warnings.length}: ${cells.truncate(first, Math.max(8, cols - 12))}`, style: 'accent' },
    ], color));
  }
  return rows;
}

// The navigation: one button per view. The buttons are laid out from the
// exact spans that are drawn, so a click always lands on the label. The
// tab that is open carries a marker: it stays visible when the terminal
// has no color at all.
function navRows(view, cols, color) {
  const buttons = views.VIEWS.map((entry) => ({
    label: entry.label,
    action: { type: 'view', view: entry.id },
    active: entry.id === view,
  }));

  const label = (button, bracketed) => {
    const text = bracketed ? `[${button.label}]` : button.label;
    return button.active ? `▸${text}` : text;
  };

  const build = (bracketed) => {
    const spans = [];
    const hits = [];
    let col = 0;
    buttons.forEach((button, index) => {
      if (index > 0) {
        spans.push({ text: '  ', style: '' });
        col += 2;
      }
      const text = label(button, bracketed);
      spans.push({ text, style: button.active ? 'accentMarked' : 'muted' });
      hits.push({ row: 0, col0: col, col1: col + text.length, action: button.action });
      col += text.length;
    });
    return { spans, hits, width: col };
  };

  const bracketed = build(true);
  if (bracketed.width <= cols - 1) return { rows: [paint(bracketed.spans, color)], hits: bracketed.hits };

  const plain = build(false);
  if (plain.width <= cols - 1) return { rows: [paint(plain.spans, color)], hits: plain.hits };

  // The navigation does not fit: it is wrapped, one row per group of
  // buttons that fits.
  const groups = [];
  let current = [];
  let currentWidth = 0;
  buttons.forEach((button) => {
    const text = label(button, false);
    const width = cells.stringWidth(text);
    if (current.length && currentWidth + 2 + width > cols - 1) {
      groups.push(current);
      current = [];
      currentWidth = 0;
    }
    if (current.length) {
      current.push({ text: '  ', style: '' });
      currentWidth += 2;
    }
    current.push({ text, style: button.active ? 'accentMarked' : 'muted' });
    currentWidth += width;
  });
  if (current.length) groups.push(current);

  const painted = [];
  const hits = [];
  groups.forEach((group, index) => {
    const out = [];
    let col = 0;
    for (const span of group) {
      const button = buttons.find((item) => label(item, false) === span.text);
      if (button) {
        hits.push({ row: index, col0: col, col1: col + span.text.length, action: button.action });
      }
      out.push(paint([span], color)[0]);
      col += cells.stringWidth(span.text);
    }
    painted.push(out);
  });
  return { rows: painted, hits };
}

// The footer: the buttons and the keys.
function footerRows(state, cols, color) {
  const buttons = [
    { label: 'Refresh', action: { type: 'action', name: 'refresh' } },
    { label: state.paused ? 'Resume' : 'Pause', action: { type: 'action', name: 'pause' } },
    { label: state.follow ? 'Unfollow' : 'Follow', action: { type: 'action', name: 'follow' } },
    { label: 'Help', action: { type: 'view', view: 'help' } },
    { label: 'Back', action: { type: 'action', name: 'back' } },
    { label: 'Quit', action: { type: 'action', name: 'quit' } },
  ];
  const spans = [];
  const hits = [];
  let col = 0;
  buttons.forEach((button, index) => {
    if (index > 0) {
      spans.push({ text: '  ', style: '' });
      col += 2;
    }
    const text = `[${button.label}]`;
    spans.push({ text, style: 'muted' });
    hits.push({ row: 0, col0: col, col1: col + text.length, action: button.action });
    col += text.length;
  });

  const hints = [
    '↑↓ select',
    'enter details',
    'q quit',
    'r refresh',
    'space pause',
    'f follow',
    '? help',
    'esc back',
    'wheel scroll',
  ];
  // The state of the follow comes first: it is never cut by the hints.
  const status = state.follow ? '' : '(follow off)';
  const hintSpans = [];
  let hintWidth = 0;
  if (status) {
    hintSpans.push({ text: `  ${status}`, style: 'accent' });
    hintWidth = cells.stringWidth(hintSpans[0].text);
  }
  for (const hint of hints) {
    const text = hintSpans.length ? ` · ${hint}` : hint;
    if (hintWidth + cells.stringWidth(text) > cols - 1) break;
    hintSpans.push({ text, style: 'muted' });
    hintWidth += cells.stringWidth(text);
  }

  const rows = [paint(spans, color), paint(hintSpans, color)];
  const search = state.search;
  if (search && (search.active || (typeof search.query === 'string' && search.query !== ''))) {
    const query = cells.truncate(safe.stripControl(String(search.query || '')), Math.max(8, cols - 34));
    const prompt = [
      { text: ` search /${query}${search.active ? '▊' : ''}`, style: 'gold' },
      { text: search.active ? '  ·  type to filter · enter open · esc clear' : '  ·  / to edit · esc clear', style: 'muted' },
    ];
    rows.push(paint(prompt, color));
  }

  return { rows, hits };
}

// The rows of a document that is scrolled.
function documentWindow(rows, offset, height, col0, col1) {
  const out = [];
  for (let i = 0; i < height; i += 1) {
    const item = rows[offset + i];
    if (!item) break;
    out.push({ spans: item.spans, hits: item.action ? [{ col0, col1, action: item.action }] : [] });
  }
  return out;
}

// The offset of a scrolled document, bounded to its content.
function documentOffset(state, key, length, height) {
  const stored = state.scroll[key] ? state.scroll[key].detail : 0;
  const maxOffset = Math.max(0, length - height);
  return clamp(stored, 0, maxOffset);
}

// The visible part of a list pane: the selection always stays visible.
function listWindow(pane, state, height) {
  const items = pane.items || [];
  const perItem = pane.perItem || 1;
  const visible = Math.max(1, Math.floor(height / perItem));
  const maxOffset = Math.max(0, items.length - visible);
  const key = pane.key || 'agents';
  const selected = state.selection[key] ? state.selection[key].index : 0;
  const stored = state.scroll[key] ? state.scroll[key].list : 0;
  let offset = clamp(stored, 0, maxOffset);
  if (selected < offset) offset = selected;
  if (selected >= offset + visible) offset = selected - visible + 1;
  offset = clamp(offset, 0, maxOffset);
  const start = offset * perItem;
  return { offset, rows: pane.rows.slice(start, start + visible * perItem) };
}

// The content of a view: the rows of the content area and their hit boxes.
function buildContent(ctx) {
  const { view, snapshot, state, geom } = ctx;
  const height = geom.contentHeight;
  const width = geom.contentWidth;
  // The offset of every list and of every document, by key. A list and the
  // document of the same key are two different things: they never share
  // their offset.
  const scroll = { list: {}, detail: {} };
  const panes = [];

  if (!snapshot) {
    return {
      rows: [{
        spans: paint([{ text: '  the project has no readable record yet', style: 'muted' }], geom.color),
        hits: [],
      }],
      scroll,
      panes,
    };
  }

  // A document view: the plan or the help. It is scrolled, never selected.
  if (views.DOCUMENT_VIEWS.includes(view)) {
    const doc = view === 'help'
      ? views.helpDocument(width, snapshot.warnings)
      : views.planDocument(snapshot, width);
    const offset = documentOffset(state, view, doc.length, height);
    scroll.detail[view] = offset;
    const rows = documentWindow(doc, offset, height, 0, width)
      .map((item) => ({ ...item, spans: paint(item.spans, geom.color) }));
    panes.push({ kind: 'document', key: view, col0: 0, col1: width });
    return { rows, scroll, panes };
  }

  // The details of one item, on the whole width.
  if (state.detail) {
    const key = state.detailKey || 'agents';
    const doc = views.buildDetailPane(key, snapshot, state, width).rows;
    const offset = documentOffset(state, key, doc.length, height);
    scroll.detail[key] = offset;
    const rows = documentWindow(doc, offset, height, 0, width)
      .map((item) => ({ ...item, spans: paint(item.spans, geom.color) }));
    panes.push({ kind: 'document', key, col0: 0, col1: width });
    return { rows, scroll, panes };
  }

  // A narrow terminal: the list takes the whole width and a click opens the
  // details of the row.
  if (!geom.split) {
    const pane = view === 'overview'
      ? views.buildListPane('agents', snapshot, state, width, {
        title: 'LIVE AGENTS',
        stateKey: 'agents',
        opensDetail: true,
      })
      : views.buildListPane(view, snapshot, state, width, { opensDetail: true });
    const win = listWindow(pane, state, height);
    scroll.list[pane.key] = win.offset;
    const title = paint([{ text: ` ${pane.title}`, style: 'cyanBold' }], geom.color);
    const rows = [{ spans: title, hits: [] }];
    for (const item of win.rows) {
      rows.push({
        spans: paint(item.spans, geom.color),
        hits: item.action ? [{ col0: 0, col1: width, action: item.action }] : [],
      });
    }
    panes.push({ kind: 'list', key: pane.key, col0: 0, col1: width });
    return { rows, scroll, panes };
  }

  // The split pane: the list on the left, the details on the right.
  const leftWidth = geom.leftWidth;
  const rightWidth = geom.rightWidth;
  const leftPane = view === 'overview'
    ? views.buildListPane('agents', snapshot, state, leftWidth, {
      title: 'LIVE AGENTS',
      stateKey: 'agents',
      opensDetail: true,
    })
    : views.buildListPane(view, snapshot, state, leftWidth);
  const rightPane = view === 'overview'
    ? views.buildListPane('activity', snapshot, state, rightWidth, {
      actionType: 'open',
      title: 'RECENT ACTIVITY',
      stateKey: 'overviewActivity',
      liveFirst: true,
    })
    : views.buildDetailPane(view, snapshot, state, rightWidth);

  // The Overview carries a compact phase progress strip on a terminal that is
  // tall and wide enough for it. A small terminal keeps the plain list.
  const strip = view === 'overview' && geom.rows >= 26 && geom.cols >= 72
    ? views.phaseProgressRows(snapshot, width)
    : [];
  const bodyHeight = Math.max(1, height - strip.length);

  const left = listWindow(leftPane, state, bodyHeight - 1);
  const rightIsList = Array.isArray(rightPane.items);
  const rightKey = rightPane.key || view;
  let right;
  if (rightIsList) {
    right = listWindow(rightPane, state, bodyHeight - 1);
  } else {
    const offset = documentOffset(state, rightKey, rightPane.rows.length, bodyHeight - 1);
    right = { offset, rows: rightPane.rows.slice(offset, offset + (bodyHeight - 1)) };
  }

  scroll.list[leftPane.key] = left.offset;
  if (rightIsList) scroll.list[rightKey] = right.offset;
  else scroll.detail[rightKey] = right.offset;

  const divider = paint([{ text: DIVIDER, style: 'rule' }], geom.color);
  const leftTitle = paint([{ text: ` ${leftPane.title}`, style: 'cyanBold' }], geom.color);
  const rightTitle = paint([{ text: ` ${rightPane.title}`, style: 'cyanBold' }], geom.color);
  const rows = [];
  for (const item of strip) rows.push({ spans: paint(item.spans, geom.color), hits: [] });
  rows.push({ spans: [...padSpans(leftTitle, leftWidth), ...divider, ...rightTitle], hits: [] });
  for (let i = 0; i < bodyHeight - 1; i += 1) {
    const l = left.rows[i];
    const r = right.rows[i];
    const spans = [];
    const hits = [];
    // Every row of the left column is padded to the width of the column:
    // the divider is always on the same column.
    spans.push(...paint(padSpans(l ? l.spans : [], leftWidth), geom.color));
    if (l && l.action) hits.push({ col0: 0, col1: leftWidth, action: l.action });
    spans.push(...divider);
    if (r) {
      spans.push(...paint(cells.clipSpans(r.spans, rightWidth), geom.color));
      if (r.action) {
        hits.push({
          col0: leftWidth + DIVIDER_WIDTH,
          col1: leftWidth + DIVIDER_WIDTH + rightWidth,
          action: r.action,
        });
      }
    }
    rows.push({ spans, hits });
  }
  panes.push({ kind: 'list', key: leftPane.key, col0: 0, col1: leftWidth });
  panes.push({
    kind: rightIsList ? 'list' : 'document',
    key: rightKey,
    col0: leftWidth + DIVIDER_WIDTH,
    col1: leftWidth + DIVIDER_WIDTH + rightWidth,
  });
  return { rows, scroll, panes };
}

// One frame of the monitor: the rows to draw and the boxes that can be
// clicked.
function buildFrame(ctx) {
  const { state, cols, rows, color } = ctx;
  const view = state.view;
  const snapshot = state.snapshot;

  const header = headerRows(snapshot, state, cols, color);
  const nav = navRows(view, cols, color);
  const footer = footerRows(state, cols, color);

  const contentTop = header.length + nav.rows.length;
  const contentHeight = Math.max(1, rows - contentTop - footer.rows.length);
  const split = !views.DOCUMENT_VIEWS.includes(view) && !state.detail && cols >= SPLIT_MIN_COLS;
  const listWidth = split ? clamp(Math.floor(cols * 0.4), 24, 46) : cols - 1;
  const leftWidth = split ? listWidth - 1 : cols - 1;
  const rightWidth = split ? Math.max(0, cols - 1 - leftWidth - DIVIDER_WIDTH) : cols - 1;
  const geom = {
    cols,
    rows,
    color,
    contentTop,
    contentHeight,
    contentWidth: cols - 1,
    split,
    listWidth,
    leftWidth,
    rightWidth,
    detailWidth: rightWidth,
    dividerWidth: DIVIDER_WIDTH,
  };

  const content = buildContent({ view, snapshot, state, geom });

  const frameRows = [];
  for (const row of header) frameRows.push(row);
  const navTop = frameRows.length;
  for (const row of nav.rows) frameRows.push(row);
  const contentTopRow = frameRows.length;
  // The content fills the area between the navigation and the footer, so the
  // footer is always the last line of the screen.
  const room = Math.max(0, rows - contentTopRow - footer.rows.length);
  for (const item of content.rows.slice(0, room)) frameRows.push(item.spans);
  while (frameRows.length < contentTopRow + room) frameRows.push([]);
  const footerTop = frameRows.length;
  for (const row of footer.rows) frameRows.push(row);

  const hits = [];
  for (const hit of nav.hits) {
    hits.push({ row0: navTop + hit.row, col0: hit.col0, col1: hit.col1, action: hit.action });
  }
  content.rows.forEach((item, index) => {
    for (const hit of item.hits || []) {
      hits.push({ row0: contentTopRow + index, col0: hit.col0, col1: hit.col1, action: hit.action });
    }
  });
  for (const hit of footer.hits) {
    hits.push({ row0: footerTop + hit.row, col0: hit.col0, col1: hit.col1, action: hit.action });
  }

  return {
    rows: frameRows,
    hits,
    scroll: content.scroll,
    panes: content.panes,
    contentHeight,
    geom,
  };
}

module.exports = {
  buildFrame,
  headerRows,
  navRows,
  footerRows,
  buildContent,
  listWindow,
  documentWindow,
  padSpans,
  SPLIT_MIN_COLS,
  DIVIDER,
  DIVIDER_WIDTH,
};
