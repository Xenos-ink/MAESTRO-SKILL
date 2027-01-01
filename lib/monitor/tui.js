'use strict';

// The interactive monitor.
//
//   const { startMonitor } = require('../monitor/tui.js');
//   startMonitor({ input, output, read, interval, mouse });
//
// `read` is a zero argument function that returns the read model of
// lib/monitor/snapshot.js. The first frame is drawn synchronously, before
// startMonitor returns, and the returned stop function is idempotent: it
// restores the terminal, stops the timer and detaches every listener.
//
// The monitor is read-only: it opens the project's own records and writes
// nothing, not into the project and not into the home.

const input = require('./input.js');
const layout = require('./layout.js');
const safe = require('./safe.js');
const terminal = require('./terminal.js');
const views = require('./views.js');

const MIN_INTERVAL = 100;
const DEFAULT_INTERVAL = 1000;
const SEARCHABLE_VIEWS = ['agents', 'activity', 'files', 'tasks'];

// The offset of the last line of a document: the layout bounds it to the
// content of the document.
const LAST = 1e9;

// The colors of the monitor: the terminal decides. Only the real terminal
// stream is colored by default; an injected stream needs an explicit color.
function colorSupported(output) {
  const env = process.env || {};
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.TERM === 'dumb') return false;
  const real = Boolean(output && output.isTTY && output === process.stdout && process.stdout.isTTY);
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '') return real;
  return real;
}

// The color mode of the output: false, '256' or 'truecolor'.
function colorMode(output) {
  if (!colorSupported(output)) return false;
  const colorterm = String((process.env || {}).COLORTERM || '').toLowerCase();
  return colorterm === 'truecolor' || colorterm === '24bit' ? 'truecolor' : '256';
}

// The row of an id. When the same id is in the list more than once, the
// row that is the closest to the one that was selected is kept: a new
// event that is put in front of the list does not move the selection.
function findClosest(list, id, preferred) {
  let best = -1;
  let bestDistance = Infinity;
  list.forEach((item, index) => {
    if (item.id !== id) return;
    const distance = Math.abs(index - preferred);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

function startMonitor(options) {
  const opts = options || {};
  const inputStream = opts.input;
  const output = opts.output;
  const read = opts.read;
  if (!inputStream || !output || typeof read !== 'function') {
    throw new TypeError('startMonitor needs an input, an output and a read function');
  }

  const interval = Math.max(MIN_INTERVAL, Number(opts.interval) || DEFAULT_INTERVAL);
  const mouse = opts.mouse !== false;
  let color;
  if (opts.color === undefined) color = colorMode(output);
  else if (opts.color === true) color = 'truecolor';
  else if (opts.color === false) color = false;
  else color = opts.color;
  const exitOnSignal = opts.exitOnSignal !== false;

  // The mode the terminal had before the monitor: it is the mode it gets
  // back when the monitor stops.
  const priorRawMode = Boolean(inputStream.isRaw);

  const state = {
    view: 'overview',
    detail: false,
    detailKey: null,
    focus: 'list',
    paused: false,
    follow: true,
    snapshot: null,
    error: null,
    updatedAt: null,
    spin: 0,
    selection: {},
    scroll: {},
    search: { active: false, query: '', view: null },
  };
  for (const key of [...views.VIEW_IDS, 'overviewActivity']) {
    state.selection[key] = { id: null, index: 0 };
    state.scroll[key] = { list: 0, detail: 0 };
  }

  let stopped = false;
  let timer = null;
  // The boxes of the frame that is on the screen: a click is only ever
  // tested against them.
  let hits = [];
  // The panes of the frame that is on the screen: the wheel scrolls the
  // pane under the pointer.
  let panes = [];
  // The height of the content of the last frame: a page is a page.
  let contentHeight = 20;
  // The renderer that only writes what changed.
  const renderer = terminal.createRenderer();

  // --- the model ------------------------------------------------------------

  // Keeps the selection on the same item when the snapshot is refreshed.
  function anchorSelection() {
    for (const key of views.SELECTION_KEYS) {
      const list = views.itemsFor(key, state.snapshot, state);
      const current = state.selection[key];
      if (!list.length) {
        state.selection[key] = { id: null, index: 0 };
        continue;
      }
      let index = current.index;
      if (key === 'activity' && state.follow) {
        // The newest entry is the one that is followed.
        index = 0;
      } else if (current.id) {
        const found = findClosest(list, current.id, current.index);
        if (found >= 0) index = found;
      }
      index = Math.max(0, Math.min(index, list.length - 1));
      state.selection[key] = { id: list[index].id, index };
    }
  }

  // One read of the project. A read that fails keeps the last picture and
  // shows why it failed.
  function refresh() {
    try {
      state.snapshot = read();
      state.error = null;
      state.updatedAt = Date.now();
      state.spin += 1;
      anchorSelection();
    } catch (err) {
      state.error = err && err.message ? String(err.message) : 'the project could not be read';
    }
  }

  // --- the drawing ----------------------------------------------------------

  function draw() {
    if (stopped) return;
    const cols = Math.max(24, Number(output.columns) || 80);
    const rows = Math.max(8, Number(output.rows) || 24);
    let frame;
    try {
      frame = layout.buildFrame({ state, cols, rows, color });
    } catch (err) {
      // A frame that cannot be drawn must not leave a silent screen: the
      // reason is written on the last line.
      state.error = err && err.message ? String(err.message) : 'the frame could not be drawn';
      try {
        const message = safe.stripControl(state.error).replace(/\s+/g, ' ').trim();
        output.write(`\x1b[${rows};1H\x1b[Kthe monitor could not draw the frame: ${message}`);
      } catch {
        // The terminal is gone: there is nothing left to say.
      }
      return;
    }
    // The offset of every list and of every document is written back: the
    // scroll of a document is always bounded to its content.
    for (const [key, value] of Object.entries((frame.scroll && frame.scroll.list) || {})) {
      const target = state.scroll[key];
      if (target) target.list = value;
    }
    for (const [key, value] of Object.entries((frame.scroll && frame.scroll.detail) || {})) {
      const target = state.scroll[key];
      if (target) target.detail = value;
    }
    hits = frame.hits;
    panes = frame.panes || [];
    contentHeight = frame.contentHeight || contentHeight;
    renderer.render(output, frame.rows, cols);
  }

  // --- the actions ----------------------------------------------------------

  function setView(view) {
    if (!views.VIEW_IDS.includes(view)) return;
    state.view = view;
    state.detail = false;
    state.detailKey = null;
    state.focus = 'list';
    state.search = { active: false, query: '', view: null };
    anchorSelection();
    draw();
  }

  function cycle(step) {
    const index = views.VIEW_IDS.indexOf(state.view);
    const next = (index + step + views.VIEW_IDS.length) % views.VIEW_IDS.length;
    setView(views.VIEW_IDS[next]);
  }

  function selectItem(key, id, index) {
    const current = state.selection[key];
    if (!current) return;
    if (current.id !== id) {
      state.selection[key] = { id, index };
      if (state.scroll[key]) state.scroll[key] = { list: 0, detail: 0 };
    } else {
      state.selection[key] = { id, index };
    }
  }

  // The key of the details of the current view.
  function detailKeyFor(view) {
    if (view === 'overview') return 'agents';
    return view;
  }

  function openDetail(key) {
    const target = key || detailKeyFor(state.view);
    const list = views.itemsFor(target, state.snapshot, state);
    if (!list.length) return;
    state.detail = true;
    state.detailKey = target;
    if (state.scroll[target]) state.scroll[target].detail = 0;
    draw();
  }

  function back() {
    if (state.detail) {
      state.detail = false;
      state.detailKey = null;
      draw();
      return;
    }
    if (state.view === 'help') {
      setView('overview');
      return;
    }
    state.focus = 'list';
    draw();
  }

  // Moves the selection of a list.
  function moveSelection(key, delta) {
    const list = views.itemsFor(key, state.snapshot, state);
    if (!list.length) return;
    const current = state.selection[key] || { index: 0 };
    const index = Math.max(0, Math.min(list.length - 1, current.index + delta));
    if ((key === 'activity' || key === 'overviewActivity') && index !== current.index) {
      // The owner reads an entry: the monitor stops following the newest one.
      state.follow = false;
    }
    selectItem(key, list[index].id, index);
    draw();
  }

  // Scrolls a document: the plan, the help or the details of an item.
  function scrollDocument(key, delta) {
    const scroll = state.scroll[key];
    if (!scroll) return;
    scroll.detail = Math.max(0, scroll.detail + delta);
    draw();
  }

  function scrollDocumentTo(key, index) {
    const scroll = state.scroll[key];
    if (!scroll) return;
    scroll.detail = index <= 0 ? 0 : LAST;
    draw();
  }

  function pageSize() {
    return Math.max(1, contentHeight - 1);
  }

  // The arrow keys and the page keys.
  function move(delta) {
    if (state.detail) {
      scrollDocument(state.detailKey || 'agents', delta);
      return;
    }
    if (views.DOCUMENT_VIEWS.includes(state.view)) {
      scrollDocument(state.view, delta);
      return;
    }
    if (state.focus === 'detail') {
      const doc = panes.find((item) => item.kind === 'document');
      if (doc) {
        scrollDocument(doc.key, delta);
        return;
      }
      const list = panes.filter((item) => item.kind === 'list')[1];
      if (list) {
        moveSelection(list.key, delta);
        return;
      }
    }
    moveSelection(detailKeyFor(state.view), delta);
  }

  // The home and the end keys.
  function moveTo(index) {
    if (state.detail) {
      scrollDocumentTo(state.detailKey || 'agents', index);
      return;
    }
    if (views.DOCUMENT_VIEWS.includes(state.view)) {
      scrollDocumentTo(state.view, index);
      return;
    }
    const key = detailKeyFor(state.view);
    const list = views.itemsFor(key, state.snapshot, state);
    if (!list.length) return;
    const target = Math.max(0, Math.min(list.length - 1, index));
    selectItem(key, list[target].id, target);
    draw();
  }

  function togglePause() {
    state.paused = !state.paused;
    draw();
  }

  function toggleFollow() {
    state.follow = !state.follow;
    draw();
  }

  function doAction(name) {
    if (name === 'refresh') {
      refresh();
      draw();
      return;
    }
    if (name === 'pause') {
      togglePause();
      return;
    }
    if (name === 'follow') {
      toggleFollow();
      return;
    }
    if (name === 'help') {
      setView('help');
      return;
    }
    if (name === 'back') {
      back();
      return;
    }
    if (name === 'quit') {
      stop();
    }
  }

  // --- the input ------------------------------------------------------------

  // The live search of a list view: the selection returns to the first match
  // of the new query.
  function resetSearchSelection() {
    const view = state.search.view;
    const keys = view === 'overview' ? ['agents', 'overviewActivity'] : [view];
    for (const key of keys) {
      if (state.selection[key]) state.selection[key] = { id: null, index: 0 };
    }
    anchorSelection();
  }

  function startSearch() {
    if (!SEARCHABLE_VIEWS.includes(state.view) || state.detail) return;
    state.search = { active: true, query: '', view: state.view };
    draw();
  }

  function clearSearch() {
    state.search = { active: false, query: '', view: null };
    anchorSelection();
    draw();
  }

  // A key while the search is open. `true` means it was consumed by the
  // search; the arrows and the page keys still move through the matches.
  function handleSearchKey(event) {
    if (!state.search.active) return false;
    const key = event.key;
    if (key === 'esc') {
      clearSearch();
      return true;
    }
    if (key === 'enter') {
      state.search.active = false;
      openDetail();
      return true;
    }
    if (key === 'backspace') {
      if (state.search.query !== '') {
        state.search.query = state.search.query.slice(0, -1);
        resetSearchSelection();
      }
      draw();
      return true;
    }
    if (key === 'space') {
      state.search.query += ' ';
      resetSearchSelection();
      draw();
      return true;
    }
    if (typeof key === 'string' && key.length === 1 && !event.ctrl && key >= ' ') {
      state.search.query += key;
      resetSearchSelection();
      draw();
      return true;
    }
    return false;
  }

  function onKey(event) {
    const key = event.key;
    if (event.ctrl && (key === 'c' || key === 'C')) {
      stop();
      return;
    }
    if (handleSearchKey(event)) return;
    if (key >= '1' && key <= '6') {
      setView(views.VIEWS[Number(key) - 1].id);
      return;
    }
    if (key === '8') {
      setView('learning');
      return;
    }
    switch (key) {
      case 'q':
      case 'Q':
        stop();
        return;
      case 'r':
      case 'R':
        refresh();
        draw();
        return;
      case 'space':
        togglePause();
        return;
      case 'f':
      case 'F':
        toggleFollow();
        return;
      case '?':
      case '7':
        setView('help');
        return;
      case '/':
        startSearch();
        return;
      case 'tab':
        cycle(1);
        return;
      case 'backtab':
        cycle(-1);
        return;
      case 'esc':
        if (state.search && state.search.query) {
          clearSearch();
          return;
        }
        back();
        return;
      case 'enter':
        openDetail();
        return;
      case 'up':
        move(-1);
        return;
      case 'down':
        move(1);
        return;
      case 'pageup':
        move(-pageSize());
        return;
      case 'pagedown':
        move(pageSize());
        return;
      case 'home':
        moveTo(0);
        return;
      case 'end':
        moveTo(LAST);
        return;
      case 'left':
        state.focus = 'list';
        draw();
        return;
      case 'right':
        state.focus = 'detail';
        draw();
        return;
      default:
        return;
    }
  }

  // The box under the pointer, or null.
  function findHit(row, col) {
    for (const hit of hits) {
      if (hit.row0 === row && col >= hit.col0 && col < hit.col1) return hit;
    }
    return null;
  }

  // The pane under the pointer, or null.
  function paneAt(col) {
    for (const pane of panes) {
      if (col >= pane.col0 && col < pane.col1) return pane;
    }
    return null;
  }

  // The wheel: the pane under the pointer is the one that scrolls.
  function wheel(delta, event) {
    const col = event.col - 1;
    if (state.detail) {
      scrollDocument(state.detailKey || 'agents', delta);
      return;
    }
    if (views.DOCUMENT_VIEWS.includes(state.view)) {
      scrollDocument(state.view, delta);
      return;
    }
    const pane = paneAt(col);
    if (pane) {
      if (pane.kind === 'document') {
        scrollDocument(pane.key, delta);
        return;
      }
      moveSelection(pane.key, delta);
      return;
    }
    // The pointer is between the panes: the focus decides.
    if (state.focus === 'detail') {
      const doc = panes.find((item) => item.kind === 'document');
      if (doc) {
        scrollDocument(doc.key, delta);
        return;
      }
    }
    moveSelection(detailKeyFor(state.view), delta);
  }

  // The row of a list that was clicked.
  function clickedIndex(action) {
    const list = views.itemsFor(action.key, state.snapshot, state);
    const byId = list.findIndex((item) => item.id === action.id);
    if (byId >= 0) return byId;
    if (Number.isInteger(action.index) && action.index >= 0 && action.index < list.length) {
      return action.index;
    }
    return -1;
  }

  function onMouse(event) {
    if (event.action === 'release' || event.action === 'motion') return;
    if (event.button === 'wheelUp') {
      wheel(-3, event);
      return;
    }
    if (event.button === 'wheelDown') {
      wheel(3, event);
      return;
    }
    const row = event.row - 1;
    const col = event.col - 1;
    if (row < 0 || col < 0) return;
    const hit = findHit(row, col);
    if (!hit) return;
    const action = hit.action;
    if (action.type === 'view') {
      setView(action.view);
      return;
    }
    if (action.type === 'select' || action.type === 'open') {
      const key = action.key;
      const index = clickedIndex(action);
      if (index < 0) return;
      selectItem(key, action.id, index);
      if (key === 'activity' || key === 'overviewActivity') {
        // The owner opens an entry: the monitor stops following the newest
        // one, so the entry stays where it was read.
        state.follow = false;
      }
      if (action.type === 'open' || action.opensDetail) {
        openDetail(key);
        return;
      }
      draw();
      return;
    }
    doAction(action.name || action.type);
  }

  const parser = input.createParser((event) => {
    if (!stopped) {
      if (event.type === 'mouse') onMouse(event);
      else onKey(event);
    }
  });

  function onData(chunk) {
    try {
      parser.push(chunk);
    } catch {
      // A malformed input never stops the monitor.
    }
  }

  // A stream that fails is never read as a key: the monitor stops and the
  // terminal is restored.
  function onStreamError() {
    if (stopped) return;
    stop();
  }

  function onResize() {
    // The terminal changed its size: every row is drawn again.
    renderer.reset();
    draw();
  }

  // --- the life cycle -------------------------------------------------------

  function stop() {
    if (stopped) return;
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    parser.reset();
    if (typeof inputStream.removeListener === 'function') {
      inputStream.removeListener('data', onData);
      inputStream.removeListener('error', onStreamError);
      inputStream.removeListener('end', onStreamError);
      inputStream.removeListener('close', onStreamError);
    }
    if (typeof output.removeListener === 'function') output.removeListener('resize', onResize);
    if (typeof inputStream.setRawMode === 'function') {
      try {
        // The terminal gets the mode it had before the monitor started.
        inputStream.setRawMode(priorRawMode);
      } catch {
        // A terminal that refuses the change is still restored as far as possible.
      }
    }
    if (typeof inputStream.pause === 'function') {
      try {
        inputStream.pause();
      } catch {
        // The stream may already be closed.
      }
    }
    terminal.leave(output, { mouse, color });
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }

  function onSignal(signal) {
    stop();
    if (!exitOnSignal) return;
    // The default behaviour of the signal is restored once the terminal is
    // back in its normal state.
    process.removeListener(signal, onSignal);
    try {
      process.kill(process.pid, signal);
    } catch {
      // The process is already gone.
    }
  }

  // The terminal is set up first, so the very first frame is drawn on the
  // alternate screen.
  terminal.enter(output, { mouse });
  if (typeof inputStream.setRawMode === 'function') {
    try {
      inputStream.setRawMode(true);
    } catch {
      // A terminal without raw mode still works with the keyboard.
    }
  }
  if (typeof inputStream.setEncoding === 'function') {
    try {
      inputStream.setEncoding('utf8');
    } catch {
      // The stream may not support it; the parser copes with buffers.
    }
  }
  if (typeof inputStream.resume === 'function') inputStream.resume();
  if (typeof inputStream.on === 'function') {
    inputStream.on('data', onData);
    inputStream.on('error', onStreamError);
    inputStream.on('end', onStreamError);
    inputStream.on('close', onStreamError);
  }
  if (typeof output.on === 'function') output.on('resize', onResize);
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);

  // The first frame is synchronous: the picture is on the screen when
  // startMonitor returns.
  refresh();
  draw();

  timer = setInterval(() => {
    if (stopped || state.paused) return;
    refresh();
    draw();
  }, interval);
  // The refresh never keeps a process alive on its own: the input stream
  // does that. A monitor that was never stopped does not hold a shell.
  if (typeof timer.unref === 'function') timer.unref();

  return stop;
}

module.exports = { startMonitor, colorSupported, colorMode };
