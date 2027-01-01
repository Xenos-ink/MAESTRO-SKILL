'use strict';

// The content of the monitor: what every view shows.
//
// A view is a list of panes, and a pane is a list of rows. A row carries its
// spans (the text and the style of every piece of it) and, when the row is
// clickable, the action that opens it. The hit boxes of the UI are computed
// from these very rows (see layout.js), so a click can only ever reach what
// is on the screen.
//
// The data comes from the read model of lib/monitor/snapshot.js and is
// already sanitized and masked. Nothing here writes anything.

const cells = require('./cells.js');
const safe = require('./safe.js');
const statusVocab = require('./status.js');

const VIEWS = [
  { id: 'overview', label: 'Overview', key: '1' },
  { id: 'agents', label: 'Agents', key: '2' },
  { id: 'activity', label: 'Activity', key: '3' },
  { id: 'files', label: 'Files', key: '4' },
  { id: 'plan', label: 'Plan', key: '5' },
  { id: 'tasks', label: 'Tasks', key: '6' },
  { id: 'help', label: 'Help', key: '?' },
  { id: 'learning', label: 'Learning', key: '8' },
];

const VIEW_IDS = VIEWS.map((view) => view.id);

// The views whose content is a document and not a list of rows: they are
// scrolled, they are never selected.
const DOCUMENT_VIEWS = ['plan', 'help', 'learning'];

// The keys of the selections. The overview shares the selection of the
// agents: it is the same list of rows.
const SELECTION_KEYS = ['agents', 'activity', 'overviewActivity', 'files', 'tasks'];

// The symbol of a status. The symbols are narrow, they are not emoji, and
// they stay readable when the terminal has no color at all.
const SYMBOLS = {
  running: '●',
  idle: '○',
  finished: '✓',
  failed: '✗',
  interrupted: '!',
  stale: '·',
  unknown: '?',
};

const KIND_SYMBOLS = {
  'recorded-edit': '✎',
  'failed-attempt': '✗',
  'intended-use': '◦',
  'native-event': '◈',
  'shell-event': '$',
  'tool-event': '·',
};

// The label of a kind of event. A tool that was only INTENDED to touch a
// file and a tool that was REFUSED are never shown like a recorded edit.
const KIND_LABELS = {
  'recorded-edit': 'edit',
  'failed-attempt': 'failed',
  'intended-use': 'intent',
  'native-event': 'event',
  'shell-event': 'shell',
  'tool-event': 'event',
};

const EMPTY = {
  agents: 'no agent is recorded in this project yet',
  activity: 'no activity is recorded yet',
  files: 'no file has been recorded yet',
  tasks: 'no task is recorded yet',
};

// The marker of the selected row. It is a character and not a color: the
// selection stays visible when the terminal has no color at all.
const MARKER = '› ';

// --- the small helpers --------------------------------------------------------

// One span of a row. The text is stripped of every control character one
// last time: a span is the only thing that ever reaches the terminal.
function s(text, style) {
  return { text: safe.stripControl(String(text === null || text === undefined ? '' : text)), style: style || '' };
}

// One row of a pane.
function row(spans, action) {
  return { spans: spans.filter(Boolean), action: action || null };
}

// The symbol of a status.
function symbolOf(status) {
  return SYMBOLS[status] || '?';
}

// The marker of the selected row, or the space of an unselected one.
function marker(selected) {
  return selected ? MARKER : '  ';
}

// The semantic color of a status, a kind and an agent type. The symbols keep
// their shape when the terminal has no color at all.
function statusStyle(status, selected) {
  if (selected) return 'accentBold';
  switch (status) {
    case 'running': return 'mintBold';
    case 'idle': return 'lav';
    case 'finished': return 'mint';
    case 'failed': return 'coralBold';
    case 'interrupted': return 'amberBold';
    case 'stale': return 'dim';
    default: return 'muted';
  }
}

function kindStyle(kind, selected) {
  if (selected) return 'accentBold';
  switch (kind) {
    case 'recorded-edit': return 'mint';
    case 'failed-attempt': return 'coralBold';
    case 'intended-use': return 'lav';
    case 'native-event': return 'cyan';
    case 'shell-event': return 'gold';
    case 'tool-event': return 'dim';
    default: return 'muted';
  }
}

function isDelegate(agent) {
  if (!agent || typeof agent !== 'object') return false;
  if (agent.type === 'delegate') return true;
  return typeof agent.actor === 'string' && agent.actor.startsWith('cli:');
}

function agentTypeOf(agent) {
  return isDelegate(agent) ? 'CLI' : 'AGENT';
}

function agentTypeStyle(agent) {
  return isDelegate(agent) ? 'lavBold' : 'mintBold';
}

// A horizontal meter: `█` for the filled part and `░` for the rest.
function meter(percent, width = 8) {
  const w = Math.max(1, Math.floor(width));
  const value = clamp(Number.isFinite(percent) ? percent : 0, 0, 100);
  const filled = Math.round((value / 100) * w);
  return '█'.repeat(filled) + '░'.repeat(w - filled);
}

// The part of a phase that is done, by its status and its tasks. The formula
// lives in status.js: the terminal and the browser share it.
function phasePercent(phase, snapshot) {
  return statusVocab.phasePercent(phase, snapshot && snapshot.tasks);
}

// The color tone of a phase, from its class.
function phaseTone(status, strong) {
  const cls = statusVocab.phaseClass(status);
  if (cls === 'done') return strong ? 'mintBold' : 'mint';
  if (cls === 'queued') return strong ? 'dim' : 'muted';
  return strong ? 'cyanBold' : 'cyan';
}

// The compact progress strip of the Overview: one `█░` meter per phase.
function phaseProgressRows(snapshot, width) {
  const phases = Array.isArray(snapshot && snapshot.phases) ? snapshot.phases : [];
  if (!phases.length) return [];
  const rows = [row([
    s('▸ PHASE PROGRESS', 'cyanBold'),
    s(`  ${phases.length} phase${phases.length === 1 ? '' : 's'}`, 'muted'),
  ])];
  const limit = Math.max(20, width);
  let spans = [s(' ', '')];
  let used = 1;
  for (const phase of phases) {
    const percent = phasePercent(phase, snapshot);
    const status = statusVocab.normalize(phase && phase.status) || 'unknown';
    const title = phase && phase.title ? cells.truncate(phase.title, 16) : '';
    const chip = [];
    chip.push(s(
      `${symbolOf(status)} ${phase.id} `,
      phaseTone(status, true),
    ));
    if (title) chip.push(s(`${title} `, 'value'));
    chip.push(s(
      meter(percent, 8),
      phaseTone(status, false),
    ));
    chip.push(s(` ${percent}%  `, 'muted'));
    const chipWidth = chip.reduce((sum, span) => sum + cells.stringWidth(span.text), 0);
    if (used + chipWidth > limit && spans.length > 1) {
      rows.push(row(spans));
      spans = [s(' ', '')];
      used = 1;
    }
    spans.push(...chip);
    used += chipWidth;
  }
  if (spans.length > 1) rows.push(row(spans));
  return rows;
}

// The clock of an ISO timestamp, or a dash when there is no timestamp.
function clockOf(ts) {
  if (!ts) return '--:--:--';
  const when = new Date(ts);
  if (Number.isNaN(when.getTime())) return '--:--:--';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(when.getHours())}:${p(when.getMinutes())}:${p(when.getSeconds())}`;
}

// The date and the clock of an ISO timestamp.
function stampOf(ts) {
  if (!ts) return '-';
  const when = new Date(ts);
  if (Number.isNaN(when.getTime())) return '-';
  const p = (n) => String(n).padStart(2, '0');
  return `${when.getFullYear()}-${p(when.getMonth() + 1)}-${p(when.getDate())} ${p(when.getHours())}:${p(when.getMinutes())}:${p(when.getSeconds())}`;
}

// How long a run took.
function elapsedOf(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '-';
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

// A sanitized effort level string from a monitor snapshot.
function effortText(snapshot) {
  const eff = snapshot && snapshot.effort;
  if (typeof eff === 'string' && eff.trim() !== '') return safe.sanitizeText(eff, 20);
  if (eff && typeof eff === 'object' && typeof eff.effort === 'string' && eff.effort.trim() !== '') {
    return safe.sanitizeText(eff.effort, 20);
  }
  return 'medium';
}

// A value that is never empty.
function orDash(value) {
  if (value === null || value === undefined) return '-';
  const text = String(value).trim();
  return text === '' ? '-' : text;
}

// A number between two bounds.
function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

// The name of a project: the last part of its path.
function projectName(root) {
  const text = String(root || '').replace(/[\\/]+$/, '');
  const parts = text.split(/[\\/]/);
  return parts.length ? parts[parts.length - 1] : 'project';
}

// The path of a file, relative to the root of the project.
function relativePath(root, target) {
  const base = String(root || '').replace(/[\\/]+$/, '');
  const text = String(target || '');
  if (!text) return '';
  if (base && text.startsWith(base)) {
    return text.slice(base.length).replace(/^[\\/]/, '').split('\\').join('/');
  }
  return text;
}

// A section title.
function section(title) {
  return row([s(`▸ ${title}`, 'cyanBold')]);
}

// The rows of one labelled field. The value is wrapped under the label.
function fieldRows(label, value, width) {
  const head = `  ${cells.padEnd(label, 12)}`;
  const headWidth = cells.stringWidth(head);
  const body = Math.max(8, width - headWidth);
  const parts = cells.wrap(orDash(value), body);
  const rows = [];
  parts.forEach((part, index) => {
    rows.push(row([s(index === 0 ? head : ' '.repeat(headWidth), 'label'), s(part, 'value')]));
  });
  return rows.length ? rows : [row([s(head, 'label')])];
}

// The rows of a title and of a long value. The value is wrapped under the
// title: a long run id or a long path is never cut for good.
function titleRows(label, value, width) {
  const parts = cells.wrap(orDash(value), Math.max(8, width - label.length - 2));
  const rows = [];
  parts.forEach((part, index) => {
    const head = index === 0 ? `${label}  ` : ' '.repeat(label.length + 2);
    rows.push(row([s(head, 'cyanBold'), s(part, 'value')]));
  });
  return rows;
}

// The rows of one bullet of a list.
function bulletRows(text, width) {
  const indent = '    ';
  const body = Math.max(8, width - cells.stringWidth(indent) - 2);
  const parts = cells.wrap(orDash(text), body);
  const rows = [];
  parts.forEach((part, index) => {
    rows.push(row([
      s(index === 0 ? `${indent}- ` : ' '.repeat(cells.stringWidth(indent) + 2), 'muted'),
      s(part, 'value'),
    ]));
  });
  return rows;
}

// The rows of an empty pane.
function emptyRows(text) {
  return [row([s(`  ${text}`, 'muted')])];
}

// A review record in the snapshot is already a safe path, but a raw task
// review holds an object ({path, sha256, ...}): show its path, never
// "[object Object]".
function reviewPath(value) {
  if (!value) return null;
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  if (typeof value === 'object' && typeof value.path === 'string') return value.path;
  return null;
}

function reviewOutcome(review) {
  if (typeof review.verifyOutcome === 'string' && review.verifyOutcome) return review.verifyOutcome;
  const verify = review.verify;
  if (verify && typeof verify === 'object' && typeof verify.overall === 'number') {
    return verify.overall === 0 ? 'passed (overall 0)' : `failed (overall ${verify.overall})`;
  }
  return null;
}

function reviewReviewer(review) {
  if (typeof review.reviewer === 'string' && review.reviewer) return review.reviewer;
  const independent = review.independent;
  if (independent && typeof independent === 'object' && typeof independent.reviewer === 'string') {
    return independent.reviewer;
  }
  return null;
}

// The lines of the out-of-scope set of a task: a path and, when recorded,
// the contract it was judged against.
function outOfScopeLines(task) {
  const list = Array.isArray(task && task.outOfScope) ? task.outOfScope : [];
  const out = [];
  for (const item of list) {
    if (!item) continue;
    if (typeof item === 'string') out.push(item);
    else if (typeof item.path === 'string' && item.path) {
      out.push(item.contract ? `${item.path} (contract ${item.contract})` : item.path);
    }
  }
  return out;
}

// --- the items of the lists ----------------------------------------------------
//
// The identity of an item is stable: it is what the selection is anchored to
// while the snapshot is refreshed. It never carries the position of the item
// in the list: a new event that is put in front of the list must not move the
// selection.

// The live agents come first: a running agent is more useful than one that
// ended. The idle and the ended ones are never hidden.
function agentItems(snapshot) {
  const agents = Array.isArray(snapshot && snapshot.agents) ? snapshot.agents : [];
  const ranked = agents.map((agent, index) => ({ agent, index }));
  const rank = (entry) => {
    if (entry.agent && entry.agent.active) return 0;
    if (entry.agent && entry.agent.stale) return 2;
    return 1;
  };
  ranked.sort((a, b) => {
    const diff = rank(a) - rank(b);
    return diff !== 0 ? diff : a.index - b.index;
  });
  return ranked.map((entry) => ({ id: String(entry.agent.id), value: entry.agent }));
}

// The activity, newest first. The identity of an entry is its content: the
// same entry that is put in front of the list keeps its identity, so the
// selection of the reader survives the refresh.
function activityItems(snapshot, options = {}) {
  const entries = Array.isArray(snapshot && snapshot.activity) ? snapshot.activity : [];
  let list = entries;
  if (options.liveFirst) {
    // The active tool calls come first, then the recent dated changes; the
    // tool calls of the finished runs are history and come last.
    const active = [];
    const recent = [];
    const historical = [];
    for (const entry of entries) {
      if (entry && entry.live === true) active.push(entry);
      else if (entry && entry.ts) recent.push(entry);
      else historical.push(entry);
    }
    list = [...active, ...recent, ...historical];
  }
  // Two identical events (for example the same tool call recorded twice)
  // still get two distinct identities: the selection and a click target the
  // right row.
  const seen = new Map();
  return list.map((entry) => {
    const base = `${(entry && entry.ts) || ''}|${entry && entry.actor}|${entry && entry.tool}|${((entry && entry.paths) || []).join(',')}`;
    const count = (seen.get(base) || 0) + 1;
    seen.set(base, count);
    return { id: count === 1 ? base : `${base}#${count}`, value: entry };
  });
}

function fileItems(snapshot) {
  const files = Array.isArray(snapshot && snapshot.files) ? snapshot.files : [];
  return files.map((file) => ({ id: String(file.path), value: file }));
}

function taskItems(snapshot) {
  const tasks = Array.isArray(snapshot && snapshot.tasks) ? snapshot.tasks : [];
  return tasks.map((task) => ({ id: String(task.id), value: task }));
}

// The searchable text of an item: the identity, the labels and the paths of
// the record, never its hidden fields.
function searchTextFor(key, value) {
  if (!value || typeof value !== 'object') return '';
  const parts = [];
  const push = (item) => {
    if (item !== null && item !== undefined && item !== '') parts.push(String(item));
  };
  if (key === 'agents') {
    push(value.id);
    push(value.actor);
    push(value.engine);
    push(value.taskId);
    push(value.phase);
    push(value.status);
    push(value.type);
    push(value.host);
    if (value.lastTool) {
      push(value.lastTool.tool);
      push(value.lastTool.path);
    }
  } else if (key === 'activity' || key === 'overviewActivity') {
    push(value.actor);
    push(value.tool);
    push(value.kind);
    push(value.stage);
    push(value.ts);
    push(value.source);
    push(value.run);
    push(value.live === true ? 'live' : 'history');
    for (const item of value.paths || []) push(item);
  } else if (key === 'files') {
    push(value.path);
    push(value.actor);
    push(value.tool);
  } else if (key === 'tasks') {
    push(value.id);
    push(value.phase);
    push(value.status);
    push(value.implementer);
    push(value.objective);
    push(value.context);
    push(value.expectedOutput);
  }
  return parts.join(' ').toLowerCase();
}

// The active search query of a selection key, or an empty string.
function queryFor(key, state) {
  const search = state && state.search;
  if (!search || typeof search.query !== 'string' || search.query === '') return '';
  const view = search.view || '';
  if (view === key) return search.query.toLowerCase();
  if (view === 'overview' && (key === 'agents' || key === 'overviewActivity')) {
    return search.query.toLowerCase();
  }
  return '';
}

function applySearch(key, list, state) {
  const query = queryFor(key, state);
  if (!query) return list;
  return list.filter((item) => searchTextFor(key, item.value).includes(query));
}

// A snapshot with its lists filtered by the active search of the view.
function filteredSnapshot(key, snapshot, state) {
  const query = queryFor(key, state);
  if (!query || !snapshot) return snapshot;
  const keep = (value) => searchTextFor(key, value).includes(query);
  if (key === 'agents') {
    return { ...snapshot, agents: (Array.isArray(snapshot.agents) ? snapshot.agents : []).filter(keep) };
  }
  if (key === 'activity' || key === 'overviewActivity') {
    return { ...snapshot, activity: (Array.isArray(snapshot.activity) ? snapshot.activity : []).filter(keep) };
  }
  if (key === 'files') {
    return { ...snapshot, files: (Array.isArray(snapshot.files) ? snapshot.files : []).filter(keep) };
  }
  if (key === 'tasks') {
    return { ...snapshot, tasks: (Array.isArray(snapshot.tasks) ? snapshot.tasks : []).filter(keep) };
  }
  return snapshot;
}

// The items a view selects.
function items(view, snapshot) {
  if (view === 'overview' || view === 'agents') return agentItems(snapshot);
  if (view === 'activity') return activityItems(snapshot);
  if (view === 'files') return fileItems(snapshot);
  if (view === 'tasks') return taskItems(snapshot);
  return [];
}

// The items of a selection key, filtered by the search when one is active.
function itemsFor(key, snapshot, state) {
  let list = [];
  if (key === 'agents') list = agentItems(snapshot);
  else if (key === 'activity') list = activityItems(snapshot);
  else if (key === 'overviewActivity') list = activityItems(snapshot, { liveFirst: true });
  else if (key === 'files') list = fileItems(snapshot);
  else if (key === 'tasks') list = taskItems(snapshot);
  return applySearch(key, list, state);
}

// --- the panes -----------------------------------------------------------------

// The list of the agents. Each agent takes two rows: the identity and the
// status, then the engine, the task and the tool it is using.
function agentPane(snapshot, width, selected, key) {
  const list = agentItems(snapshot);
  if (!list.length) return { title: 'AGENTS (0)', rows: emptyRows(EMPTY.agents), perItem: 1, items: list };
  const inner = Math.max(12, width - cells.stringWidth(MARKER));
  const rows = [];
  list.forEach((item, index) => {
    const agent = item.value;
    const isSelected = index === selected;
    const action = { type: 'select', key, id: item.id, index };
    const status = orDash(agent.status);
    // A long run id keeps its head and its tail: the handle stays short and
    // two runs never look the same.
    const idText = cells.truncateMiddle(agent.id, Math.max(8, inner - cells.stringWidth(status) - 5));
    rows.push(row([
      s(marker(isSelected), isSelected ? 'accentBold' : ''),
      s(`${symbolOf(agent.status)} `, statusStyle(agent.status, isSelected)),
      s(idText, isSelected ? 'accentBold' : 'value'),
      s(`  ${status}`, isSelected ? 'accent' : 'muted'),
      s(`  ${agentTypeOf(agent)}`, isSelected ? 'accent' : agentTypeStyle(agent)),
    ], action));
    const detail = [
      agent.engine || 'unknown engine',
      agent.taskId || 'no task',
      agent.lastTool
        ? `${agent.lastTool.tool}${agent.lastTool.path ? ` ${agent.lastTool.path}` : ''}`
        : 'no tool',
    ].join(' · ');
    rows.push(row([
      s(`${marker(false)}  ${cells.truncate(detail, Math.max(8, inner - 2))}`, 'muted'),
    ], action));
  });
  return { title: `AGENTS (${list.length})`, rows, perItem: 2, items: list };
}

// The list of the activity: the newest first. Every entry takes two rows:
// what happened, and the file it touched. The path keeps its own line, so it
// is never cut for good.
function activityPane(snapshot, width, selected, key, options = {}) {
  const list = activityItems(snapshot, options);
  if (!list.length) return { title: 'ACTIVITY (0)', rows: emptyRows(EMPTY.activity), perItem: 1, items: list };
  const rows = [];
  const inner = Math.max(16, width - cells.stringWidth(MARKER));
  // The budget of the first row: the clock, the actor and the tool are cut
  // before the path is. The path has the whole width of the column.
  const usable = Math.max(14, inner - 1);
  const kindWidth = 6;
  const actorWidth = clamp(Math.floor(usable * 0.28), 6, 20);
  const toolWidth = clamp(Math.floor(usable * 0.16), 4, 14);
  list.forEach((item, index) => {
    const entry = item.value;
    const isSelected = index === selected;
    // An undated entry is live only when the run it belongs to is active;
    // the old tool calls of the finished runs are history.
    const clock = entry.ts
      ? cells.truncate(clockOf(entry.ts), 8)
      : (entry.live === true ? 'live' : 'history').padEnd(8);
    const kind = entry.kind === 'native-event' && entry.stage
      ? cells.truncate(entry.stage, kindWidth)
      : KIND_LABELS[entry.kind] || 'event';
    const actor = cells.truncateMiddle(entry.actor, actorWidth);
    const tool = cells.truncate(entry.tool, toolWidth);
    const paths = cells.truncate((entry.paths || []).join(', ') || '(no file)', Math.max(8, inner - 2));
    const action = options.actionType === 'open'
      ? { type: 'open', key, id: item.id, index }
      : { type: 'select', key, id: item.id, index };
    rows.push(row([
      s(marker(isSelected), isSelected ? 'accentBold' : ''),
      s(`${clock} `, 'muted'),
      s(`${KIND_SYMBOLS[entry.kind] || '·'} `, kindStyle(entry.kind, isSelected)),
      s(`${cells.padEnd(kind, kindWidth)} `, isSelected ? 'accentBold' : kindStyle(entry.kind, false)),
      s(`${actor} `, isSelected ? 'accentBold' : 'value'),
      s(tool, isSelected ? 'accent' : 'muted'),
    ], action));
    rows.push(row([
      s(`${marker(false)}  ${paths}`, isSelected ? 'accent' : 'muted'),
    ], action));
  });
  return { title: `ACTIVITY (${list.length})`, rows, perItem: 2, items: list };
}

// The list of the recorded files. The path is the identity of the file: it
// keeps its own line and is never cut for good.
function filePane(snapshot, width, selected, key) {
  const list = fileItems(snapshot);
  if (!list.length) return { title: 'FILES (0)', rows: emptyRows(EMPTY.files), perItem: 1, items: list };
  const inner = Math.max(14, width - cells.stringWidth(MARKER));
  const rows = [];
  list.forEach((item, index) => {
    const file = item.value;
    const isSelected = index === selected;
    rows.push(row([
      s(marker(isSelected), isSelected ? 'accentBold' : ''),
      s(cells.truncate(file.path, Math.max(8, inner - 2)), isSelected ? 'accentBold' : 'value'),
    ], { type: 'select', key, id: item.id, index }));
    const actor = cells.truncate(file.actor || 'unknown', Math.max(8, inner - 12));
    rows.push(row([
      s(`${marker(false)}  ${actor} · ${file.edits} edit${file.edits === 1 ? '' : 's'}`, 'muted'),
    ], { type: 'select', key, id: item.id, index }));
  });
  return { title: `FILES (${list.length})`, rows, perItem: 2, items: list };
}

// The list of the tasks.
function taskPane(snapshot, width, selected, key) {
  const list = taskItems(snapshot);
  if (!list.length) return { title: 'TASKS (0)', rows: emptyRows(EMPTY.tasks), perItem: 1, items: list };
  const inner = Math.max(14, width - cells.stringWidth(MARKER));
  const rows = [];
  list.forEach((item, index) => {
    const task = item.value;
    const isSelected = index === selected;
    rows.push(row([
      s(marker(isSelected), isSelected ? 'accentBold' : ''),
      s(cells.truncateMiddle(task.id, Math.max(8, inner - 26)), isSelected ? 'accentBold' : 'value'),
      s(`  ${orDash(task.status)}`, isSelected ? 'accent' : 'muted'),
      s(`  phase ${orDash(task.phase)}`, 'muted'),
    ], { type: 'select', key, id: item.id, index }));
  });
  return { title: `TASKS (${list.length})`, rows, perItem: 1, items: list };
}

// The detail of one agent: what it is, what it was told and what it did.
function agentDetail(snapshot, agent, width) {
  const rows = [];
  rows.push(...titleRows('AGENT', agent.id, width));
  rows.push(...fieldRows('status', orDash(agent.status), width));
  rows.push(...fieldRows('actor', agent.actor, width));
  rows.push(...fieldRows('engine', agent.engine, width));
  rows.push(...fieldRows('model', agent.model, width));
  rows.push(...fieldRows('host', agent.host, width));
  rows.push(...fieldRows('task', agent.taskId, width));
  rows.push(...fieldRows('phase', agent.phase, width));
  rows.push(...fieldRows('started', agent.startedAt, width));
  rows.push(...fieldRows('elapsed', elapsedOf(agent.elapsedMs), width));
  rows.push(...fieldRows('last action', agent.lastActionAt, width));
  rows.push(...fieldRows('last tool', agent.lastTool
    ? `${agent.lastTool.tool}${agent.lastTool.path ? ` on ${agent.lastTool.path}` : ''}`
    : null, width));
  rows.push(...fieldRows('last stage', agent.lastStage, width));
  rows.push(...fieldRows('outcome', agent.outcome, width));
  rows.push(...fieldRows('exit', agent.exit, width));
  rows.push(...fieldRows('source', agent.source, width));
  rows.push(...fieldRows('run', agent.run, width));

  const task = (snapshot.tasks || []).find((item) => item.id === agent.taskId);
  if (task) {
    rows.push(row([]));
    rows.push(section('TASK INSTRUCTIONS'));
    rows.push(...fieldRows('task', task.id, width));
    rows.push(...fieldRows('objective', task.objective, width));
    for (const item of task.constraints || []) rows.push(...bulletRows(item, width));
    for (const item of task.verification || []) rows.push(...bulletRows(item, width));
    const outOfScope = outOfScopeLines(task);
    if (outOfScope.length) {
      rows.push(row([]));
      rows.push(section('OUT OF SCOPE'));
      for (const item of outOfScope) rows.push(...bulletRows(item, width));
    }
    rows.push(...fieldRows('evidence', task.evidence, width));
  }

  // The files of the agent: the ones it edited and the ones it touched
  // before somebody else edited them.
  const files = (snapshot.files || []).filter((file) => (
    file.actor === agent.actor
    || (Array.isArray(file.history) && file.history.some((entry) => entry && entry.actor === agent.actor))
  ));
  rows.push(row([]));
  rows.push(section('LINKED FILES'));
  if (!files.length) rows.push(row([s('  no file is attributed to this agent', 'muted')]));
  for (const file of files) {
    rows.push(row([
      s(`  ${cells.truncate(file.path, Math.max(10, width - 14))} `, 'value'),
      s(`${file.edits} edit(s)`, 'muted'),
    ]));
  }

  const actions = (snapshot.activity || []).filter((entry) => entry.actor === agent.actor);
  rows.push(row([]));
  rows.push(section('RECENT ACTIONS'));
  if (!actions.length) rows.push(row([s('  no action is recorded for this agent', 'muted')]));
  for (const entry of actions.slice(0, 8)) {
    rows.push(row([
      s(`  ${cells.truncate(clockOf(entry.ts), 8)} `, 'muted'),
      s(`${entry.tool} `, 'value'),
      s(cells.truncate((entry.paths || []).join(', ') || '(no file)', Math.max(8, width - 28)), 'muted'),
    ]));
  }
  return rows;
}

// The detail of one activity entry: what it is and where it comes from.
function activityDetail(entry, width) {
  const rows = [];
  rows.push(...titleRows('ACTIVITY', entry.actor, width));
  rows.push(...fieldRows('kind', entry.kind, width));
  rows.push(...fieldRows('source', entry.source, width));
  rows.push(...fieldRows('actor', entry.actor, width));
  rows.push(...fieldRows('tool', entry.tool, width));
  rows.push(...fieldRows('time', entry.ts ? stampOf(entry.ts) : null, width));
  rows.push(...fieldRows('stage', entry.stage, width));
  rows.push(...fieldRows('host', entry.host, width));
  rows.push(...fieldRows('run', entry.run, width));
  rows.push(...fieldRows('result', entry.ok === null ? 'unknown' : entry.ok ? 'recorded' : 'refused', width));
  rows.push(row([]));
  rows.push(section('PATHS'));
  if (!entry.paths || !entry.paths.length) rows.push(row([s('  no file is named by this entry', 'muted')]));
  for (const item of entry.paths || []) {
    for (const line of cells.wrap(item, Math.max(10, width - 4))) {
      rows.push(row([s(`  ${line}`, 'value')]));
    }
  }
  return rows;
}

// The detail of one file: who touched it and when.
function fileDetail(file, width) {
  const rows = [];
  rows.push(...titleRows('FILE', file.path, width));
  rows.push(...fieldRows('actor', file.actor, width));
  rows.push(...fieldRows('tool', file.tool, width));
  rows.push(...fieldRows('last change', file.ts ? stampOf(file.ts) : null, width));
  rows.push(...fieldRows('edits', file.edits, width));
  rows.push(row([]));
  rows.push(section('HISTORY'));
  const history = Array.isArray(file.history) ? file.history : [];
  if (!history.length) rows.push(row([s('  no earlier change is recorded', 'muted')]));
  for (const entry of history.slice().reverse()) {
    rows.push(row([
      s(`  ${cells.truncate(clockOf(entry.ts), 8)} `, 'muted'),
      s(`${entry.actor} `, 'value'),
      s(entry.tool, 'muted'),
      s(entry.ok === false ? '  refused' : '', 'muted'),
    ]));
  }
  return rows;
}

// The detail of one task: the whole directive.
function taskDetail(task, width) {
  const rows = [];
  rows.push(...titleRows('TASK', task.id, width));
  rows.push(...fieldRows('status', task.status, width));
  rows.push(...fieldRows('phase', task.phase, width));
  rows.push(...fieldRows('implementer', task.implementer, width));
  rows.push(row([]));
  rows.push(section('OBJECTIVE'));
  rows.push(...fieldRows('objective', task.objective, width));
  if (task.context) {
    rows.push(row([]));
    rows.push(section('CONTEXT'));
    rows.push(...fieldRows('context', task.context, width));
  }
  if ((task.scope || []).length) {
    rows.push(row([]));
    rows.push(section('SCOPE'));
    for (const item of task.scope) rows.push(...bulletRows(item, width));
  }
  if ((task.constraints || []).length) {
    rows.push(row([]));
    rows.push(section('CONSTRAINTS'));
    for (const item of task.constraints) rows.push(...bulletRows(item, width));
  }
  if ((task.assumptions || []).length) {
    rows.push(row([]));
    rows.push(section('ASSUMPTIONS'));
    for (const item of task.assumptions) rows.push(...bulletRows(item, width));
  }
  if ((task.verification || []).length) {
    rows.push(row([]));
    rows.push(section('VERIFICATION'));
    for (const item of task.verification) rows.push(...bulletRows(item, width));
  }
  if ((task.completionCriteria || []).length) {
    rows.push(row([]));
    rows.push(section('COMPLETION CRITERIA'));
    for (const item of task.completionCriteria) rows.push(...bulletRows(item, width));
  }
  if (task.expectedOutput) {
    rows.push(row([]));
    rows.push(section('EXPECTED OUTPUT'));
    rows.push(...fieldRows('output', task.expectedOutput, width));
  }
  if (task.brief && (task.brief.text || task.brief.path)) {
    rows.push(row([]));
    rows.push(section('BRIEF'));
    if (task.brief.path) rows.push(...fieldRows('brief', task.brief.path, width));
    for (const line of cells.wrap(task.brief.text || '', Math.max(10, width - 4))) {
      rows.push(row([s(`  ${line}`, 'value')]));
    }
  }
  rows.push(row([]));
  rows.push(section('EVIDENCE'));
  rows.push(...fieldRows('evidence', task.evidence, width));
  if (task.contract && task.contract.path) rows.push(...fieldRows('contract', task.contract.path, width));
  const outOfScope = outOfScopeLines(task);
  if (outOfScope.length) {
    rows.push(row([]));
    rows.push(section('OUT OF SCOPE'));
    for (const item of outOfScope) rows.push(...bulletRows(item, width));
  }
  const review = task.review && typeof task.review === 'object' ? task.review : null;
  const diffPath = review ? reviewPath(review.diff) : null;
  const verifyPath = review ? reviewPath(review.verify) : null;
  const independentPath = review ? reviewPath(review.independent) : null;
  const outcome = review ? reviewOutcome(review) : null;
  const reviewer = review ? reviewReviewer(review) : null;
  if (review && (diffPath || verifyPath || independentPath || outcome || reviewer)) {
    rows.push(row([]));
    rows.push(section('REVIEW'));
    if (diffPath) rows.push(...fieldRows('diff', diffPath, width));
    if (verifyPath) rows.push(...fieldRows('verify', verifyPath, width));
    if (outcome) rows.push(...fieldRows('outcome', outcome, width));
    if (independentPath) rows.push(...fieldRows('independent', independentPath, width));
    if (reviewer) rows.push(...fieldRows('reviewer', reviewer, width));
  }
  return rows;
}

// The plan: its path, its text and the phases of the project.
function planDocument(snapshot, width) {
  const rows = [];
  const plan = snapshot.plan || {};
  rows.push(...titleRows('PLAN', relativePath(snapshot.root, plan.path) || '(unknown)', width));
  rows.push(row([
    s(`  status ${orDash(plan.status)}`, 'muted'),
    s(plan.revision ? `  revision ${plan.revision}` : '', 'muted'),
  ]));
  rows.push(row([]));
  const text = plan.text ? plan.text : '(the plan of this project is missing)';
  for (const line of cells.wrap(text, Math.max(10, width - 4))) {
    rows.push(row([s(`  ${line}`, 'value')]));
  }
  rows.push(row([]));
  rows.push(section('PHASES'));
  const phases = Array.isArray(snapshot.phases) ? snapshot.phases : [];
  if (!phases.length) rows.push(row([s('  no phase is recorded', 'muted')]));
  for (const phase of phases) {
    const percent = phasePercent(phase, snapshot);
    const status = String(phase.status || '').toLowerCase();
    const title = phase.title ? `${cells.truncate(phase.title, Math.max(10, width - 42))}  ` : '';
    rows.push(row([
      s(`  ${symbolOf(phase.status)} ${phase.id}  `, statusStyle(status, false)),
      s(title, 'value'),
      s(`${meter(percent, 8)} `, phaseTone(phase.status, false)),
      s(`${String(percent).padStart(3, ' ')}%  `, 'muted'),
      s(orDash(phase.status), 'muted'),
    ]));
    if (phase.objective) rows.push(...fieldRows('objective', phase.objective, width));
    if (Array.isArray(phase.outOfScope) && phase.outOfScope.length) {
      rows.push(...fieldRows('out of scope', phase.outOfScope.join(' · '), width));
    }
  }
  return rows;
}

// The rows of a list of pairs: the label keeps its column and the value is
// wrapped under it.
function pairRows(pairs, width) {
  const labelWidth = 13;
  const rows = [];
  for (const pair of pairs) {
    const label = pair[0] === undefined || pair[0] === null ? '' : String(pair[0]);
    const value = pair[1] === undefined || pair[1] === null ? '' : String(pair[1]);
    const head = `  ${cells.padEnd(label, labelWidth)}`;
    const body = Math.max(8, width - labelWidth - 2);
    const parts = cells.wrap(value, body);
    parts.forEach((part, index) => {
      rows.push(row([
        s(index === 0 ? head : ' '.repeat(labelWidth + 2), 'muted'),
        s(part, 'value'),
      ]));
    });
  }
  return rows;
}

// The help of the monitor. Every value is wrapped: the help stays readable
// in a narrow terminal.
function helpDocument(width, warnings = []) {
  const rows = [];
  rows.push(...titleRows('HELP', 'the keys of the monitor', width));
  rows.push(row([]));

  const sections = [
    ['VIEWS', [
      ['1 .. 6', 'Overview, Agents, Activity, Files, Plan, Tasks'],
      ['7 / ?', 'show this help'],
      ['8', 'show Learning'],
      ['tab', 'cycle the views'],
    ]],
    ['KEYS', [
      ['up / down', 'select a row, or scroll a document'],
      ['enter', 'open the details of the selected row'],
      ['/', 'search the list, live'],
      ['esc', 'clear the search or go back'],
      ['backspace', 'delete the last search character'],
      ['r', 'refresh now'],
      ['space', 'pause and resume the refresh'],
      ['f', 'follow the newest entry'],
      ['left / right', 'focus the list or detail pane'],
      ['page up/down', 'scroll a page'],
      ['home / end', 'the first or last row or line'],
      ['q', 'quit'],
    ]],
    ['MOUSE', [
      ['click', 'a tab, a row or a button opens it'],
      ['wheel', 'scrolls the pane under the pointer'],
    ]],
    ['SOURCES', [
      ['project', '.maestro/project/ (state, phases, plan, history, effort)'],
      ['session', '.maestro/session/ (current, active runs, native events)'],
      ['audit', '.maestro/audit/changes.jsonl and the run logs'],
    ]],
    ['NOTE', [
      ['', 'The monitor is read-only: it never writes into the project.'],
    ]],
  ];

  for (const entry of sections) {
    rows.push(section(entry[0]));
    rows.push(...pairRows(entry[1], width));
    rows.push(row([]));
  }

  if (warnings.length) {
    rows.push(section(`WARNINGS (${warnings.length})`));
    for (const warning of warnings) {
      for (const line of cells.wrap(String(warning || ''), Math.max(10, width - 4))) {
        rows.push(row([s(`  ${line}`, 'value')]));
      }
    }
    rows.push(row([]));
  }
  return rows;
}

// The learning document uses only bounded counters and validated lesson IDs
// from the opt-in snapshot. No lesson or proposal text is displayed.
function learningDocument(snapshot, width) {
  const learning = snapshot && snapshot.learning;
  const rows = [];
  const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : '-';
  const labels = {
    architectureSuggestions: 'architecture',
    repeatedViolations: 'repeat errors',
    contradictions: 'contradict.',
  };
  const fields = (source, keys) => keys.map((key) => [labels[key] || key, count(source && source[key])]);
  const available = (part) => part && part.available === true;
  const unavailable = () => rows.push(...emptyRows('learning data unavailable'));
  const statuses = ['total', 'candidate', 'confirmed', 'approved', 'deprecated', 'rejected', 'merged'];

  rows.push(section('PROJECT LEARNING'));
  if (!available(learning && learning.project)) unavailable();
  else {
    const project = learning.project;
    rows.push(...pairRows(fields(project.lessons, statuses), width));
    rows.push(...pairRows(fields(project, ['recurring', 'exceptions', 'architectureSuggestions']), width));
    rows.push(...pairRows(fields(project.proposals, ['pending', 'deferred']), width));
    const recent = Array.isArray(project.recent) ? project.recent.slice(0, 5) : [];
    for (const entry of recent) {
      if (!entry || typeof entry.id !== 'string' ||
          !/^PL-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(entry.id)) continue;
      const status = statuses.includes(entry.status) ? entry.status : '-';
      rows.push(...pairRows([['recent', entry.id + ' ' + status]], width));
    }
  }
  rows.push(section('GLOBAL LEARNING'));
  if (!available(learning && learning.global)) unavailable();
  else rows.push(...pairRows(fields(learning.global.lessons, statuses), width));
  rows.push(section('CURRENT MISSION'));
  if (!available(learning && learning.mission)) unavailable();
  else rows.push(...pairRows(fields(learning.mission, [
    'retrieved', 'included', 'applicable', 'applied', 'ignored', 'violated',
    'repeatedViolations', 'contradictions',
  ]), width));
  return rows;
}

// --- the assembly --------------------------------------------------------------

// The list pane of a view. `options.title` replaces the title,
// `options.actionType` decides what a click on a row does and
// `options.opensDetail` says that a click opens the details of the row.
function buildListPane(view, snapshot, state, width, options = {}) {
  // The overview shows the agents: it shares the selection of the agents
  // view, so the same row is the selected one in the two views.
  const key = options.stateKey || (view === 'overview' ? 'agents' : view);
  // A pane that is not the selection of a view selects nothing: -1 keeps
  // every row in its normal state.
  const selected = state.selection[key] ? state.selection[key].index : -1;
  const source = filteredSnapshot(key, snapshot, state);
  let pane;
  if (view === 'activity') {
    pane = activityPane(source, width, selected, key, options);
  } else if (view === 'files') {
    pane = filePane(source, width, selected, key);
  } else if (view === 'tasks') {
    pane = taskPane(source, width, selected, key);
  } else {
    pane = agentPane(source, width, selected, key);
  }
  if (options.title) pane.title = options.title;
  pane.key = key;
  if (options.opensDetail) {
    for (const item of pane.rows) {
      if (item.action) item.action.opensDetail = true;
    }
  }
  return pane;
}

// The detail pane of a selection key.
function buildDetailPane(key, snapshot, state, width) {
  const list = itemsFor(key, snapshot, state);
  const selected = state.selection[key] ? state.selection[key].index : 0;
  const item = list[selected];
  if (key === 'activity' || key === 'overviewActivity') {
    if (!item) return { title: 'DETAIL', key, rows: emptyRows('no activity is selected') };
    return { title: 'DETAIL', key, rows: activityDetail(item.value, width) };
  }
  if (key === 'files') {
    if (!item) return { title: 'DETAIL', key, rows: emptyRows('no file is selected') };
    return { title: 'DETAIL', key, rows: fileDetail(item.value, width) };
  }
  if (key === 'tasks') {
    if (!item) return { title: 'DETAIL', key, rows: emptyRows('no task is selected') };
    return { title: 'DETAIL', key, rows: taskDetail(item.value, width) };
  }
  if (!item) return { title: 'DETAIL', key, rows: emptyRows('no agent is selected') };
  return { title: 'DETAIL', key, rows: agentDetail(snapshot, item.value, width) };
}

module.exports = {
  VIEWS,
  VIEW_IDS,
  DOCUMENT_VIEWS,
  SELECTION_KEYS,
  MARKER,
  items,
  itemsFor,
  searchTextFor,
  queryFor,
  filteredSnapshot,
  phaseProgressRows,
  phasePercent,
  meter,
  isDelegate,
  buildListPane,
  buildDetailPane,
  planDocument,
  helpDocument,
  learningDocument,
  projectName,
  relativePath,
  symbolOf,
  clockOf,
  stampOf,
  elapsedOf,
  effortText,
  orDash,
  section,
  fieldRows,
  titleRows,
  bulletRows,
  emptyRows,
  row,
  s,
};
