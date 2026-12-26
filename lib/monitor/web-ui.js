'use strict';

// The web monitor's static UI: the HTML shell and the monitor-demo.html
// stylesheet. The client script that renders the read-only snapshot lives in
// web-client.js: project data is fetched from /api/snapshot and every dynamic
// value is HTML-escaped in the client.

const { client } = require('./web-client.js');

const INTERVAL_DEFAULT = 1000;
const INTERVAL_MIN = 250;
const INTERVAL_MAX = 10000;

function shell(interval) {
  let ms = Number(interval);
  if (!Number.isFinite(ms) || ms < INTERVAL_MIN || ms > INTERVAL_MAX) ms = INTERVAL_DEFAULT;
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="color-scheme" content="dark">',
    `<meta name="maestro-interval" content="${Math.round(ms)}">`,
    '<title>Maestro Monitor</title>',
    '<link rel="stylesheet" href="/app.css">',
    '</head>',
    '<body>',
    '<div class="crt-overlay" aria-hidden="true"></div>',
    '<div class="shell" id="app"></div>',
    '<div id="toast" class="toast" role="status" aria-live="polite"></div>',
    '<div id="overlay-root"></div>',
    '<script defer src="/app.js"></script>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

const CSS = String.raw`:root {
  --bg: #050912;
  --bg-2: #070d18;
  --panel: #0a121f;
  --panel-hi: #0d1828;
  --line: #1b3045;
  --line-2: #294760;
  --text: #d8e4ef;
  --dim: #8297aa;
  --muted: #52697e;
  --mint: #6ef7c6;
  --mint-2: #2dd4a0;
  --lav: #b9a8ff;
  --amber: #ffc56b;
  --coral: #ff7d7d;
  --cyan: #67d8ff;
  --pin: #ffe08a;
  --mono: Consolas, "Cascadia Mono", "SFMono-Regular", Menlo, "Courier New", monospace;
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  background:
    radial-gradient(1200px 700px at 78% -10%, rgba(52, 104, 142, .15), transparent 60%),
    radial-gradient(900px 520px at -10% 110%, rgba(110, 247, 198, .06), transparent 55%),
    var(--bg);
  color: var(--text);
  font-family: var(--mono);
  font-size: 14px;
  line-height: 1.42;
  overflow: hidden;
  font-variant-ligatures: none;
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}
button, input { font: inherit; }
button { color: inherit; }
button:focus-visible, a:focus-visible, [tabindex]:focus-visible, input:focus-visible {
  outline: 1px solid var(--cyan);
  outline-offset: 2px;
}
::selection { background: rgba(110, 247, 198, .28); color: #fff; }
* { scrollbar-width: thin; scrollbar-color: #24445f #060c15; }
*::-webkit-scrollbar { width: 8px; height: 8px; }
*::-webkit-scrollbar-track { background: #060c15; }
*::-webkit-scrollbar-thumb { background: #24445f; border: 1px solid #060c15; }
*::-webkit-scrollbar-thumb:hover { background: #326080; }

.crt-overlay {
  position: fixed; inset: 0; z-index: 50; pointer-events: none;
  background:
    repeating-linear-gradient(to bottom, rgba(255,255,255,.022) 0 1px, transparent 1px 3px),
    radial-gradient(ellipse at center, transparent 58%, rgba(0,0,0,.28) 100%);
  opacity: .65;
}
.shell {
  position: relative; z-index: 1;
  height: 100vh; height: 100dvh;
  display: flex; flex-direction: column; overflow: hidden;
}
kbd {
  font: inherit; font-size: 10px; line-height: 1.35;
  border: 1px solid currentColor; padding: 0 4px; opacity: .72;
  white-space: nowrap;
}

/* Header */
.topbar {
  flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between;
  flex-wrap: wrap; gap: 8px 16px; padding: 8px 14px;
  border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, #08101d 0%, #060b14 100%);
}
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
.logo {
  display: grid; grid-template-columns: repeat(5, 6px); grid-auto-rows: 6px; gap: 2px;
  padding: 5px; border: 1px solid var(--line-2); background: #050b13;
  box-shadow: inset 0 0 18px rgba(110,247,198,.09); flex: 0 0 auto;
}
.logo-cell { width: 6px; height: 6px; background: transparent; }
.logo-cell.on {
  background: var(--mint);
  box-shadow: 0 0 6px rgba(110,247,198,.35);
  animation: eqpulse 2.4s steps(2, end) infinite;
}
.brand-copy { min-width: 0; }
.brand-title { font-size: 17px; font-weight: 800; letter-spacing: .12em; color: #eefaf5; line-height: 1.15; white-space: nowrap; }
.brand-title span { color: var(--mint); }
.brand-sub { font-size: 10.5px; color: var(--dim); letter-spacing: .075em; margin-top: 3px; white-space: nowrap; }
.brand-sub .slashes { color: var(--line-2); }
.brand-sub .demo-inline { color: var(--mint); }
.top-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 5px; min-width: 0; }
.meta-chip {
  display: inline-flex; align-items: center; gap: 5px; white-space: nowrap;
  border: 1px solid var(--line); background: #07101b; padding: 3px 7px;
  font-size: 10.5px; line-height: 1.45; color: var(--dim); letter-spacing: .03em;
}
.meta-k { color: var(--muted); font-size: 9.5px; letter-spacing: .09em; }
.clock-chip { color: #cfe0ed; }
.clock-chip b { color: var(--mint); letter-spacing: .08em; }
.pill {
  display: inline-flex; align-items: center; border: 1px solid var(--mint);
  background: var(--mint); color: #03120e; font-size: 11px; font-weight: 800;
  letter-spacing: .13em; padding: 3px 7px; line-height: 1.45;
}
.pill.warn { border-color: var(--amber); background: var(--amber); color: #201400; }

/* Buttons and controls */
.btn {
  appearance: none; -webkit-appearance: none;
  background: #08111e; color: var(--dim); border: 1px solid var(--line-2);
  padding: 5px 8px; min-height: 30px; font-size: 11px; font-weight: 600;
  letter-spacing: .055em; cursor: pointer; display: inline-flex; align-items: center;
  justify-content: center; gap: 6px; white-space: nowrap; line-height: 1.12;
  text-transform: uppercase; transition: border-color .12s, color .12s, background .12s;
}
.btn:hover { border-color: var(--mint); color: #f0fff9; background: rgba(110,247,198,.06); }
.btn:active { transform: translateY(1px); }
.btn[aria-pressed="true"], .btn.is-on {
  background: var(--mint); border-color: var(--mint); color: #03120e; font-weight: 800;
}
.btn.pause-btn { min-width: 150px; }
.btn.pause-btn[aria-pressed="true"] {
  background: rgba(255,197,107,.1); border-color: var(--amber); color: var(--amber);
}
.btn-cyan { border-color: rgba(103,216,255,.55); color: var(--cyan); }
.btn-cyan:hover { border-color: var(--cyan); background: rgba(103,216,255,.08); color: #eafaff; }
.btn[disabled] { opacity: .32; cursor: not-allowed; transform: none; }
.btn[disabled]:hover { border-color: var(--line-2); color: var(--dim); background: #08111e; }
.btn.pin-btn { min-height: 22px; padding: 1px 6px; color: var(--muted); border-color: var(--line); }
.btn.pin-btn.is-on { color: #201400; background: var(--pin); border-color: var(--pin); }

/* Tabs */
.tabs {
  flex: 0 0 auto; display: flex; align-items: stretch; gap: 3px;
  padding: 5px 14px 0; border-bottom: 1px solid var(--line); background: #060c15;
  overflow-x: auto; scrollbar-width: none;
}
.tabs::-webkit-scrollbar { display: none; }
.tab {
  border: 1px solid var(--line); border-bottom: 0; background: #070f1b;
  color: var(--dim); font-size: 12px; letter-spacing: .055em; padding: 6px 10px 5px;
  cursor: pointer; display: inline-flex; align-items: center; gap: 7px; white-space: nowrap;
  text-transform: uppercase; line-height: 1.2; transition: background .12s, color .12s, border-color .12s;
}
.tab:hover { color: var(--text); border-color: var(--line-2); background: #0a1625; }
.tab[aria-selected="true"] {
  background: var(--mint); color: #03110d; border-color: var(--mint); font-weight: 800;
  box-shadow: inset 0 -2px 14px rgba(0,0,0,.12);
}
.tab-num { font-size: 10px; border: 1px solid currentColor; padding: 0 3px; line-height: 1.35; opacity: .8; }
.tab-count { font-size: 10px; opacity: .62; font-weight: 400; }
.tab[aria-selected="true"] .tab-num, .tab[aria-selected="true"] .tab-count { opacity: .95; }

/* Status strip */
.statusbar {
  flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 3px 2px;
  padding: 5px 14px; border-bottom: 1px solid var(--line); background: #050b13;
  font-size: 10.5px; letter-spacing: .045em; color: var(--dim); min-height: 29px;
}
.stat {
  display: inline-flex; align-items: center; gap: 5px; padding: 1px 7px;
  border-right: 1px solid rgba(41,71,96,.55); white-space: nowrap;
}
.stat-k { color: var(--muted); }
.stat b { color: #e8f4f1; font-size: 12px; }
.stat-agent { color: var(--mint); }
.stat-agent b { color: var(--mint); }
.stat-delegate { color: var(--lav); }
.stat-delegate b { color: var(--lav); }
.stat-pin { color: var(--pin); }
.stat-pin b { color: var(--pin); }
.stat-warn { color: var(--amber); }
.stat-warn b { color: var(--amber); }
.statusbar .spacer { flex: 1 1 20px; }
.feed-stat { color: var(--mint); }
.feed-stat.is-paused { color: var(--amber); }
.feed-stat.is-error { color: var(--coral); }
.live-dot {
  display: inline-block; width: 6px; height: 6px; background: currentColor; border-radius: 50%;
  box-shadow: 0 0 7px currentColor; animation: blink 1.2s steps(2, end) infinite;
}
.feed-stat.is-paused .live-dot, .feed-stat.is-error .live-dot { animation: none; }

/* Main viewport */
.viewport {
  flex: 1 1 auto; min-height: 0; overflow: auto; padding: 10px 14px 14px; position: relative;
}
.view { display: flex; flex-direction: column; gap: 10px; width: 100%; max-width: 1780px; margin: 0 auto; }
fieldset.frame {
  border: 1px solid var(--line); margin: 0; padding: 11px 12px 12px; min-width: 0;
  background: linear-gradient(180deg, rgba(13,23,39,.93), rgba(8,14,25,.95));
  box-shadow: inset 0 1px 0 rgba(255,255,255,.025); position: relative;
}
fieldset.frame > legend {
  padding: 0 8px; margin-left: 3px; color: var(--mint); font-size: 11px; font-weight: 700;
  letter-spacing: .115em; white-space: nowrap; line-height: 1.35;
}
.panel-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 7px 12px; margin-bottom: 8px; }
.panel-title { font-size: 10.5px; letter-spacing: .085em; color: var(--dim); text-transform: uppercase; line-height: 1.5; }
.panel-title b { color: #e4f1f9; }
.panel-title .mint { color: var(--mint); }
.dim { color: var(--dim); }
.muted { color: var(--muted); }
.mint { color: var(--mint); }
.lav { color: var(--lav); }
.amber { color: var(--amber); }
.coral { color: var(--coral); }
.cyan { color: var(--cyan); }
.pin { color: var(--pin); }
.spacer { flex: 1 1 20px; }

.controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-bottom: 8px; }
.search-wrap {
  display: flex; align-items: center; gap: 6px; flex: 1 1 240px; min-width: 170px; max-width: 520px;
  border: 1px solid var(--line-2); background: #060d17; padding: 0 8px; height: 32px;
}
.search-wrap:focus-within { border-color: var(--cyan); box-shadow: inset 0 0 0 1px rgba(103,216,255,.12); }
.search-icon { color: var(--mint); font-size: 11px; flex: 0 0 auto; }
.search-input {
  flex: 1; min-width: 0; background: transparent; border: 0; outline: none;
  color: var(--text); font: inherit; font-size: 13px; height: 100%;
}
.search-input::placeholder { color: var(--muted); opacity: .9; }
.filter-chips { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
.btn.filter-chip { min-height: 28px; padding: 4px 7px; font-size: 10.5px; }
.controls-note { font-size: 10.5px; color: var(--dim); letter-spacing: .04em; margin-left: auto; white-space: nowrap; }

/* Generic badges */
.status-badge, .kind-badge, .engine-badge, .type-badge, .lang-badge, .prio-badge, .pin-pill {
  display: inline-flex; align-items: center; justify-content: center; white-space: nowrap;
  border: 1px solid var(--line-2); padding: 1px 5px; font-size: 10.5px; line-height: 1.45;
  letter-spacing: .055em; text-transform: uppercase; font-weight: 600;
}
.engine-badge {
  color: var(--lav); border-color: rgba(185,168,255,.36); background: rgba(185,168,255,.07);
  text-transform: lowercase; letter-spacing: .03em; font-size: 11px; font-weight: 500;
}
.type-agent { color: var(--mint); border-color: rgba(110,247,198,.36); background: rgba(110,247,198,.06); }
.type-delegate { color: var(--lav); border-color: rgba(185,168,255,.4); background: rgba(185,168,255,.07); }
.lang-badge { color: #9fc7dc; border-color: rgba(103,216,255,.3); background: rgba(103,216,255,.05); font-size: 10px; }
.pin-pill { color: var(--pin); border-color: rgba(255,224,138,.4); background: rgba(255,224,138,.07); }
.kind-badge.k-tool { color: #8fd8ff; border-color: rgba(103,216,255,.38); }
.kind-badge.k-edit { color: var(--mint); border-color: rgba(110,247,198,.36); }
.kind-badge.k-result { color: #c9d9e6; border-color: rgba(160,185,205,.35); }
.kind-badge.k-verify { color: var(--mint); border-color: rgba(110,247,198,.5); background: rgba(110,247,198,.06); }
.kind-badge.k-delegate { color: var(--lav); border-color: rgba(185,168,255,.45); background: rgba(185,168,255,.06); }
.kind-badge.k-warn { color: var(--amber); border-color: rgba(255,197,107,.45); background: rgba(255,197,107,.06); }
.kind-badge.k-error { color: var(--coral); border-color: rgba(255,125,125,.5); background: rgba(255,125,125,.07); }
.kind-badge.k-phase { color: #9fb4ff; border-color: rgba(159,180,255,.4); }
.status-badge.fs-edited, .status-badge.ps-done, .status-badge.ts-done { color: var(--mint); border-color: rgba(110,247,198,.36); }
.status-badge.fs-new, .status-badge.ps-active, .status-badge.ts-running { color: var(--mint); border-color: rgba(110,247,198,.55); background: rgba(110,247,198,.07); }
.status-badge.fs-warn, .status-badge.ts-waiting { color: var(--amber); border-color: rgba(255,197,107,.45); background: rgba(255,197,107,.05); }
.status-badge.ts-failed { color: var(--coral); border-color: rgba(255,125,125,.5); background: rgba(255,125,125,.06); }
.status-badge.ps-queued, .status-badge.ts-queued, .status-badge.ps-pending { color: var(--muted); border-color: var(--line); }
.status-badge.ts-review, .status-badge.ps-review, .status-badge.ps-in-progress { color: var(--lav); border-color: rgba(185,168,255,.42); }
.status-badge.ts-unknown { color: var(--dim); border-color: var(--line); }
.prio-badge.prio-critical { color: var(--coral); border-color: rgba(255,125,125,.45); }
.prio-badge.prio-high { color: var(--amber); border-color: rgba(255,197,107,.4); }
.prio-badge.prio-medium { color: #9fc7dc; border-color: rgba(103,216,255,.28); }

/* Worker states */
.state { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; font-weight: 700; letter-spacing: .045em; white-space: nowrap; }
.state-running { color: var(--mint); }
.state-waiting, .state-idle { color: var(--amber); }
.state-review { color: var(--lav); }
.state-failed, .state-interrupted, .state-stale { color: var(--coral); }
.state-done, .state-finished { color: var(--dim); }
.state-queued, .state-unknown { color: var(--muted); }
.run-dot {
  display: inline-block; width: 7px; height: 7px; flex: 0 0 auto; border-radius: 50%;
  background: var(--mint); box-shadow: 0 0 8px rgba(110,247,198,.65);
  animation: blink 1.1s steps(2, end) infinite;
}
.seq-dot { display: inline-block; width: 5px; height: 5px; background: currentColor; border-radius: 50%; margin-right: 5px; opacity: .8; }

/* Phase strip */
.phase-totals { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; font-size: 10.5px; color: var(--dim); }
.total-pill { border: 1px solid var(--line); background: #07101b; padding: 2px 6px; white-space: nowrap; letter-spacing: .04em; }
.total-pill b { color: #e6f2f8; font-size: 12px; }
.total-pill.done b { color: var(--mint); }
.total-pill.active b { color: var(--cyan); }
.total-pill.overall { border-color: rgba(110,247,198,.35); color: var(--mint); }
.phase-segments { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 6px; }
.phase-seg {
  appearance: none; -webkit-appearance: none; text-align: left; border: 1px solid var(--line);
  background: #070f1b; color: inherit; padding: 8px; cursor: pointer; min-width: 0;
  display: flex; flex-direction: column; gap: 6px; transition: border-color .12s, background .12s;
}
.phase-seg:hover { border-color: var(--mint); background: rgba(110,247,198,.035); }
.phase-seg.is-current { border-color: rgba(103,216,255,.66); box-shadow: inset 0 0 0 1px rgba(103,216,255,.13); }
.seg-top { display: flex; justify-content: space-between; align-items: center; gap: 4px; font-size: 10px; letter-spacing: .07em; }
.seg-code { color: var(--dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.seg-state { display: inline-flex; align-items: center; white-space: nowrap; font-weight: 700; }
.seg-state.status-done { color: var(--mint); }
.seg-state.status-active { color: var(--cyan); }
.seg-state.status-review { color: var(--lav); }
.seg-state.status-queued { color: var(--muted); }
.seg-title { font-size: 12.5px; font-weight: 700; color: #e6f1f8; line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.seg-meta { display: flex; justify-content: space-between; gap: 4px; font-size: 10px; color: var(--dim); letter-spacing: .02em; white-space: nowrap; }
.seg-meta b { color: #dfeef5; font-weight: 600; }

.meter { height: 7px; border: 1px solid var(--line-2); background: #060d17; overflow: hidden; }
.meter > i {
  display: block; height: 100%; background: linear-gradient(90deg, var(--mint-2), var(--mint));
  box-shadow: 0 0 12px rgba(110,247,198,.25); transition: width .35s ease;
}
.phase-seg .meter { height: 5px; }

/* Live strips and tiles */
.live-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; margin-bottom: 8px; font-size: 10.5px; letter-spacing: .045em; }
.live-strip.inline { margin-bottom: 0; }
.live-pill {
  display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--line);
  background: #07101b; padding: 3px 7px; white-space: nowrap; color: var(--dim);
}
.live-pill b { font-size: 13px; color: #e8f4f1; }
.live-pill.agent { color: var(--mint); border-color: rgba(110,247,198,.35); }
.live-pill.agent b { color: var(--mint); }
.live-pill.delegate { color: var(--lav); border-color: rgba(185,168,255,.35); }
.live-pill.delegate b { color: var(--lav); }
.live-pill.pinned { color: var(--pin); border-color: rgba(255,224,138,.3); }
.live-pill.pinned b { color: var(--pin); }
.live-tiles { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin-bottom: 8px; }
.live-tile { border: 1px solid var(--line); background: #070f1b; padding: 8px 10px; min-width: 0; }
.live-tile.agent { border-left: 3px solid var(--mint); }
.live-tile.delegate { border-left: 3px solid var(--lav); }
.live-tile.pinned { border-left: 3px solid var(--pin); }
.live-tile.neutral { border-left: 3px solid var(--line-2); }
.live-tile .lbl { font-size: 10px; color: var(--dim); letter-spacing: .085em; margin-bottom: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.live-tile.agent .lbl, .live-tile.agent .val b { color: var(--mint); }
.live-tile.delegate .lbl, .live-tile.delegate .val b { color: var(--lav); }
.live-tile.pinned .lbl, .live-tile.pinned .val b { color: var(--pin); }
.live-tile .val { display: flex; align-items: baseline; gap: 5px; white-space: nowrap; }
.live-tile .val b { font-size: 22px; line-height: 1.05; font-weight: 800; color: #e8f4f1; }
.live-tile .val span { font-size: 10px; letter-spacing: .08em; color: var(--dim); }
.live-tile .sub { font-size: 10px; color: var(--muted); margin-top: 3px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* Grids */
.overview-main { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(330px, .9fr); gap: 10px; align-items: stretch; }
.agents-main { display: grid; grid-template-columns: minmax(0, 1.55fr) minmax(330px, .85fr); gap: 10px; align-items: start; }
.two-col { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(320px, .9fr); gap: 10px; align-items: start; }
.split-wide { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(340px, .95fr); gap: 10px; align-items: start; }
.overview-main > *, .agents-main > *, .two-col > *, .split-wide > * { min-width: 0; }

/* Tables */
.table-wrap {
  overflow: auto; max-height: 460px; border: 1px solid rgba(27,48,69,.65);
  background: #070e18; position: relative;
}
table.tui { width: 100%; border-collapse: collapse; font-size: 14px; }
table.tui th {
  position: sticky; top: 0; z-index: 3; background: #0b1625; color: var(--dim);
  font-size: 10px; letter-spacing: .085em; text-align: left; font-weight: 700;
  padding: 6px 7px; border-bottom: 1px solid var(--line-2); white-space: nowrap; text-transform: uppercase;
}
table.tui td {
  padding: 6px 7px; border-bottom: 1px solid rgba(27,48,69,.5);
  vertical-align: top; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
table.tui tbody tr:last-child td { border-bottom: 0; }
.worker-row, .event-row { cursor: pointer; }
tbody tr.row:hover td { background: rgba(110,247,198,.042); }
tbody tr.row.selected td { background: rgba(103,216,255,.095); }
tbody tr.row.selected td:first-child { box-shadow: inset 3px 0 0 var(--cyan); }
.sel-mark { color: var(--cyan); font-weight: 700; }
.marker { width: 22px; padding-left: 8px !important; padding-right: 2px !important; color: var(--cyan); }
.workers-table { min-width: 620px; table-layout: fixed; }
.workers-table.agents-table { min-width: 900px; }
.events-table { min-width: 820px; table-layout: fixed; }
.files-table { min-width: 560px; table-layout: fixed; }
.cell-main { color: #e2edf6; display: flex; align-items: center; gap: 4px; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.cell-sub { font-size: 11px; color: var(--dim); margin-top: 1px; overflow: hidden; text-overflow: ellipsis; line-height: 1.4; }
.cell-sub.wrap { white-space: normal; overflow-wrap: anywhere; }
.pin-star { color: var(--pin); flex: 0 0 auto; }
.elapsed { color: #cfe0ec; font-variant-numeric: tabular-nums; }
.time-cell { color: var(--dim); font-variant-numeric: tabular-nums; font-size: 12.5px; }
.worker-mini { color: #dfeef6; }
.result-cell { font-size: 12.5px; }
.result-ok { color: #a8e8c8; }
.result-warn { color: var(--amber); }
.result-error { color: var(--coral); }
.result-info { color: var(--dim); }
.path-text { overflow-wrap: anywhere; word-break: break-word; color: #9fc7dc; font-size: 12px; }
.mini-progress { display: flex; align-items: center; gap: 5px; font-size: 11px; color: var(--dim); }
.mini-progress .meter { flex: 1; height: 5px; min-width: 34px; }
.overview-view .workers-frame .table-wrap { max-height: 266px; }
.agents-view .table-wrap { max-height: min(60vh, 600px); }
.overview-view .feed-scroll { max-height: 270px; }
.activity-view .table-wrap { max-height: min(56vh, 590px); }
.files-view .table-wrap { max-height: min(58vh, 620px); }
.tasks-view .list-scroll, .plan-view .list-scroll { max-height: min(62vh, 660px); overflow: auto; }
.help-view .list-scroll { max-height: 330px; overflow: auto; }
.empty { padding: 24px 14px; text-align: center; color: var(--dim); font-size: 12px; letter-spacing: .04em; line-height: 1.7; }
.empty b { color: var(--cyan); }

/* Inspectors and detail content */
.inspector { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.overview-view .inspector-scroll { max-height: 370px; gap: 8px; overflow-y: auto; overflow-x: hidden; padding-right: 4px; }
.agents-view .inspector-scroll { max-height: min(60vh, 600px); overflow-y: auto; overflow-x: hidden; padding-right: 4px; }
.activity-view .inspector-scroll { max-height: min(56vh, 590px); overflow-y: auto; overflow-x: hidden; padding-right: 4px; }
.files-view .inspector-scroll { max-height: min(58vh, 620px); overflow-y: auto; overflow-x: hidden; padding-right: 4px; }
.plan-view .inspector-scroll { max-height: min(62vh, 660px); overflow-y: auto; overflow-x: hidden; padding-right: 4px; }
.tasks-view .inspector-scroll { max-height: min(62vh, 660px); overflow-y: auto; overflow-x: hidden; padding-right: 4px; }
.help-view .inspector-scroll { max-height: min(68vh, 720px); overflow-y: auto; overflow-x: hidden; padding-right: 4px; }
.insp-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
.eyebrow { font-size: 10px; letter-spacing: .125em; color: var(--dim); margin-bottom: 3px; text-transform: uppercase; }
.insp-title { font-size: 15px; font-weight: 700; color: #f1fbff; line-height: 1.32; overflow-wrap: anywhere; }
.badge-line { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11px; }
.kv-grid {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 1px;
  background: var(--line); border: 1px solid var(--line);
}
.kv { background: #08111d; padding: 6px 8px; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.kv .k { font-size: 9.5px; color: var(--muted); letter-spacing: .085em; text-transform: uppercase; }
.kv .v { font-size: 12px; color: #d6e4ef; overflow-wrap: anywhere; line-height: 1.45; }
.kv-grid.worker-kv { grid-template-columns: repeat(4, minmax(0, 1fr)); }
.worker-kv .kv .v { overflow: hidden; text-overflow: ellipsis; }
.section { border-top: 1px dashed rgba(41,71,96,.65); padding-top: 9px; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.section-head {
  display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;
  color: var(--dim); font-size: 10px; letter-spacing: .1em; font-weight: 700; text-transform: uppercase;
}
.section-sub { font-size: 10.5px; color: var(--muted); letter-spacing: .025em; }
.objective { margin: 0; color: #d5e2ee; font-size: 13px; line-height: 1.58; overflow-wrap: anywhere; }
.help-body code, .objective code, .tl-note code, .file-note code { background: #050b13; border: 1px solid var(--line); padding: 0 3px; color: #b8f4de; font-size: .94em; overflow-wrap: anywhere; }
.chips { display: flex; flex-wrap: wrap; gap: 5px; }
.entity-link {
  font: inherit; background: transparent; border: 0; color: var(--mint); cursor: pointer;
  padding: 0; text-align: left; text-decoration: underline; text-decoration-color: rgba(110,247,198,.35);
  text-underline-offset: 2px; overflow-wrap: anywhere; line-height: 1.35;
}
.entity-link:hover { color: #fff; text-decoration-color: var(--mint); }
.entity-chip {
  appearance: none; -webkit-appearance: none; font: inherit; font-size: 11px; cursor: pointer;
  display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--line-2);
  background: #08111d; color: var(--mint); padding: 3px 6px; line-height: 1.35;
  max-width: 100%; text-align: left; overflow-wrap: anywhere;
}
.entity-chip:hover { border-color: var(--mint); background: rgba(110,247,198,.07); }
.entity-chip .fid { color: var(--muted); font-size: 10px; flex: 0 0 auto; }
.tool-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.tool-name { color: #9fd9ff; font-weight: 700; font-size: 12.5px; }
.tool-label { color: var(--dim); font-size: 12px; overflow-wrap: anywhere; }
.live-tag {
  display: inline-flex; align-items: center; color: var(--mint); border: 1px solid rgba(110,247,198,.4);
  padding: 0 4px; font-size: 9px; letter-spacing: .08em; line-height: 1.45; font-weight: 700; white-space: nowrap;
}
.run-label { color: var(--mint); }
.mini-events { display: flex; flex-direction: column; gap: 3px; }
.mini-event {
  display: grid; grid-template-columns: 62px 90px minmax(0, 1fr); gap: 6px; align-items: baseline;
  background: #070f1a; border: 1px solid transparent; color: var(--text); font: inherit; font-size: 11.5px;
  text-align: left; padding: 4px 6px; cursor: pointer; width: 100%; min-width: 0;
}
.mini-event:hover { border-color: var(--line-2); background: rgba(110,247,198,.04); }
.mini-time { color: var(--dim); font-size: 11px; font-variant-numeric: tabular-nums; }
.mini-msg { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.insp-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }

/* Lists for phases, tasks, help */
.list-stack { display: flex; flex-direction: column; gap: 3px; }
.item-row {
  display: flex; align-items: center; gap: 8px; padding: 7px 8px; min-width: 0;
  border: 1px solid transparent; border-bottom-color: rgba(27,48,69,.45);
  background: #070f1a; cursor: pointer; transition: background .1s, border-color .1s;
}
.item-row:hover { background: rgba(110,247,198,.045); border-color: rgba(110,247,198,.18); }
.item-row.selected { background: rgba(103,216,255,.095); border-color: rgba(103,216,255,.22); box-shadow: inset 3px 0 0 var(--cyan); }
.item-row .sel-mark { width: 11px; flex: 0 0 11px; }
.item-row .row-main { flex: 1; min-width: 0; }
.item-row .row-side { flex: 0 0 auto; display: flex; flex-direction: column; align-items: flex-end; gap: 3px; font-size: 10.5px; color: var(--dim); text-align: right; }
.item-row .cell-main { font-size: 12.5px; }
.item-row .cell-sub { font-size: 10.5px; }
.row-progress { font-variant-numeric: tabular-nums; }

/* File details */
.file-note { border-left: 2px solid var(--line-2); background: #070f1a; padding: 6px 8px; font-size: 12px; color: var(--dim); line-height: 1.5; overflow-wrap: anywhere; }
.file-note.note-warn { border-left-color: var(--amber); color: #e3c894; background: rgba(255,197,107,.045); }
.file-note.note-new { border-left-color: var(--mint); color: #aee6d2; background: rgba(110,247,198,.045); }
.timeline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0; }
.timeline li { position: relative; border-left: 1px solid var(--line-2); margin-left: 5px; padding: 0 0 10px 12px; min-width: 0; }
.timeline li:last-child { padding-bottom: 0; }
.timeline li::before { content: ''; position: absolute; left: -4px; top: 5px; width: 7px; height: 7px; background: var(--mint); border-radius: 50%; box-shadow: 0 0 0 2px #07101b; }
.tl-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 6px; font-size: 10.5px; color: var(--dim); }
.tl-note { font-size: 12px; color: #cbdbe8; margin-top: 2px; overflow-wrap: anywhere; line-height: 1.45; }
.delta-add { color: var(--mint); }
.delta-del { color: var(--coral); }

/* Phase + task docs */
.bullets { margin: 0; padding-left: 17px; display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; line-height: 1.52; color: #cbdbe8; }
.bullets li { overflow-wrap: anywhere; }
.bullets li::marker { color: var(--mint); }
.check-list { list-style: none; padding-left: 0; }
.check-list li { position: relative; padding-left: 20px; }
.check-list li::before { content: '[+]'; position: absolute; left: 0; top: 0; color: var(--mint); font-size: 10px; line-height: 1.9; }
.constraint-list { list-style: none; padding-left: 0; }
.constraint-list li { position: relative; padding-left: 16px; }
.constraint-list li::before { content: '!'; position: absolute; left: 2px; top: 0; color: var(--amber); font-weight: 700; }
.verification-list { list-style: none; padding-left: 0; gap: 5px; }
.verification-list code { display: inline-block; background: #050b13; border: 1px solid var(--line); color: #b8f4de; padding: 2px 6px; font-size: 11.5px; overflow-wrap: anywhere; max-width: 100%; }
.phase-counters { display: flex; flex-wrap: wrap; gap: 5px; font-size: 10px; color: var(--dim); letter-spacing: .04em; }
.phase-counters span { border: 1px solid var(--line); background: #07101b; padding: 2px 5px; }
.phase-notes { display: flex; flex-direction: column; gap: 5px; }
.phase-note { border-left: 2px solid var(--line-2); background: #07101b; padding: 5px 8px; }
.phase-note .note-label { display: block; font-size: 9.5px; letter-spacing: .09em; color: var(--mint); font-weight: 700; margin-bottom: 2px; }
.phase-note p { margin: 0; font-size: 12px; line-height: 1.5; color: #c7d7e4; overflow-wrap: anywhere; }
.task-stack { display: flex; flex-direction: column; gap: 4px; }
.task-link-card {
  appearance: none; -webkit-appearance: none; display: flex; align-items: center; justify-content: space-between;
  gap: 8px; background: #07101b; border: 1px solid var(--line); color: var(--text); padding: 5px 7px;
  cursor: pointer; font: inherit; font-size: 12px; text-align: left; width: 100%; min-width: 0;
}
.task-link-card:hover { border-color: var(--mint); background: rgba(110,247,198,.045); }
.task-link-card > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tl-id { color: var(--mint); }
.task-card-side { display: inline-flex; align-items: center; gap: 5px; flex: 0 0 auto; white-space: nowrap; }

/* Activity inline detail */
.feed-detail:empty { display: none; }
.inline-detail { border-top: 1px solid var(--line); margin-top: 8px; padding-top: 8px; display: flex; flex-direction: column; gap: 7px; }
.inline-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px; }
.inline-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.inline-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px 12px; }
.inline-cell { display: flex; flex-direction: column; gap: 3px; min-width: 0; font-size: 12px; color: #cbdbe8; }
.inline-cell.wide { grid-column: 1 / -1; }
.inline-cell .k { font-size: 9.5px; color: var(--muted); letter-spacing: .085em; }
.inline-cell code, .code-row code { overflow-wrap: anywhere; word-break: break-word; }
.inline-cell code { color: #c9f1e6; font-size: 11.5px; line-height: 1.5; }
.load-more { display: flex; justify-content: center; padding-top: 8px; border-top: 1px solid rgba(27,48,69,.55); margin-top: 8px; }
.stream-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 5px 8px; font-size: 10.5px; color: var(--dim); letter-spacing: .04em; }
.stream-meta b { color: #e3eff7; }
.stream-meta .sep { color: var(--line-2); }

/* Event detail */
.event-message { font-size: 13.5px; line-height: 1.5; color: #e6f1f8; overflow-wrap: anywhere; }
.code {
  margin: 0; background: #050b13; border: 1px solid #17293b; padding: 7px 9px;
  color: #c7d7e6; white-space: pre-wrap; word-break: break-word; font-family: var(--mono);
  font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; max-width: 100%;
}
.code-row { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.result-code.result-warn { color: var(--amber); border-color: rgba(255,197,107,.25); }
.result-code.result-error { color: var(--coral); border-color: rgba(255,125,125,.28); }
.result-code.result-ok { color: #a8e8c8; }
.timestamp { color: #d5e4ef; font-size: 12px; font-variant-numeric: tabular-nums; }

/* Help */
.warnings-frame {
  border-color: rgba(255,197,107,.36);
  background: linear-gradient(180deg, rgba(40,29,12,.55), rgba(16,14,12,.9));
}
fieldset.warnings-frame > legend { color: var(--amber); }
.warning-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 8px; }
.warning-card { display: flex; gap: 8px; border: 1px solid rgba(255,197,107,.22); background: rgba(255,197,107,.045); padding: 8px 10px; min-width: 0; }
.warn-mark { color: var(--amber); font-weight: 800; font-size: 16px; line-height: 1.2; flex: 0 0 auto; }
.warning-card b { color: var(--amber); font-size: 10.5px; letter-spacing: .085em; display: block; margin-bottom: 2px; }
.warning-card p { margin: 0; color: #d6c8b2; font-size: 11.5px; line-height: 1.48; overflow-wrap: anywhere; }
.help-summary { font-size: 13px; color: #cfdde9; line-height: 1.6; margin: 0 0 10px; overflow-wrap: anywhere; }
.help-body { min-width: 0; }
.help-body p { font-size: 12.5px; line-height: 1.62; color: #c6d6e4; margin: 0 0 8px; overflow-wrap: anywhere; }
.help-body h4 { font-size: 10.5px; color: var(--mint); letter-spacing: .1em; margin: 13px 0 6px; text-transform: uppercase; }
.note { border-left: 2px solid var(--cyan); background: rgba(103,216,255,.055); padding: 7px 9px; font-size: 12px; line-height: 1.55; color: #c2d5e3; margin: 8px 0; overflow-wrap: anywhere; }
.note.warn { border-left-color: var(--amber); background: rgba(255,197,107,.06); color: #e2cfa9; }
.note.danger { border-left-color: var(--coral); background: rgba(255,125,125,.06); color: #e8b6b6; }
.key-wrap { overflow: auto; border: 1px solid var(--line); background: #070e18; max-width: 100%; }
table.key-table { width: 100%; border-collapse: collapse; font-size: 12px; min-width: 520px; }
table.key-table th { text-align: left; color: var(--dim); font-size: 10px; letter-spacing: .085em; padding: 6px 8px; background: #0b1625; border-bottom: 1px solid var(--line-2); text-transform: uppercase; }
table.key-table td { padding: 6px 8px; border-bottom: 1px solid rgba(27,48,69,.5); vertical-align: top; color: #cbdbe8; line-height: 1.44; }
table.key-table tbody tr:last-child td { border-bottom: 0; }
table.key-table td:first-child { white-space: nowrap; color: var(--mint); }
.help-topic-meta { font-size: 10.5px; color: var(--dim); letter-spacing: .05em; }

/* Footer */
.keyhints {
  flex: 0 0 auto; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px;
  padding: 5px 14px; border-top: 1px solid var(--line); background: #050b14;
  color: var(--dim); font-size: 10.5px; letter-spacing: .03em; min-height: 30px;
}
.keyhints kbd { color: #c7d7e5; border-color: var(--line-2); }
.keyhints .hint { white-space: nowrap; }
.keyhints .hint-spacer { flex: 1 1 20px; }
.keyhints .hint-state { color: var(--mint); white-space: nowrap; }
.keyhints .hint-state.is-paused { color: var(--amber); }

/* Toast */
.toast {
  position: fixed; right: 16px; bottom: 54px; z-index: 110; max-width: min(430px, calc(100vw - 24px));
  background: #08131f; border: 1px solid var(--cyan); color: #dff6ff; padding: 7px 10px;
  font-size: 11px; letter-spacing: .05em; line-height: 1.5; box-shadow: 0 12px 36px rgba(0,0,0,.45);
  opacity: 0; transform: translateY(6px); pointer-events: none; transition: opacity .15s, transform .15s;
  overflow-wrap: anywhere;
}
.toast.show { opacity: 1; transform: none; }

/* Overlays */
#overlay-root:empty { display: none; }
.backdrop {
  position: fixed; inset: 0; z-index: 120; display: flex; align-items: center; justify-content: center;
  padding: 20px; background: rgba(2,6,12,.8); backdrop-filter: blur(3px);
  animation: fadeIn .13s ease;
}
.modal {
  width: min(920px, 100%); max-height: min(86vh, 900px); display: flex; flex-direction: column;
  background: #08111d; border: 1px solid var(--line-2);
  box-shadow: 0 24px 80px rgba(0,0,0,.65), 0 0 0 1px rgba(110,247,198,.05); outline: none;
}
.modal.key-modal { width: min(820px, 100%); }
.modal-head {
  display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; flex: 0 0 auto;
  padding: 12px 14px; border-bottom: 1px solid var(--line);
  background: linear-gradient(180deg, rgba(15,28,46,.96), rgba(9,17,30,.96));
}
.modal-head > div { min-width: 0; }
.modal-title { font-size: 16px; font-weight: 700; color: #effbf6; overflow-wrap: anywhere; line-height: 1.35; }
.modal-close { flex: 0 0 auto; }
.modal-body { padding: 12px 14px 16px; overflow: auto; display: flex; flex-direction: column; gap: 10px; min-height: 0; }
.modal-detail { gap: 10px; }
.warning-inline { border-left: 2px solid var(--amber); background: rgba(255,197,107,.06); padding: 8px 10px; color: #decba7; font-size: 12px; line-height: 1.55; overflow-wrap: anywhere; }

@keyframes eqpulse { 0%, 100% { opacity: 1; filter: brightness(1.12); } 50% { opacity: .52; filter: brightness(.8); } }
@keyframes blink { 0%, 49% { opacity: 1; } 50%, 100% { opacity: .22; } }
@keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: .001ms !important; animation-iteration-count: 1 !important; transition-duration: .001ms !important; }
}

@media (max-width: 1120px) {
  .phase-segments { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .overview-main, .agents-main, .two-col, .split-wide { grid-template-columns: minmax(0, 1fr); }
  .overview-view .inspector-scroll, .agents-view .inspector-scroll, .activity-view .inspector-scroll,
  .files-view .inspector-scroll, .plan-view .inspector-scroll, .tasks-view .inspector-scroll,
  .help-view .inspector-scroll { max-height: none; overflow: visible; padding-right: 0; }
  .agents-view .table-wrap, .activity-view .table-wrap, .files-view .table-wrap { max-height: 380px; }
  .tasks-view .list-scroll, .plan-view .list-scroll, .help-view .list-scroll { max-height: 340px; }
}
@media (max-width: 820px) {
  .live-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .inline-grid { grid-template-columns: 1fr; }
}
@media (max-width: 700px) {
  body { font-size: 13.5px; }
  .tabs { flex-wrap: wrap; overflow-x: visible; padding: 4px 10px 6px; gap: 3px; }
  .tab { flex: 1 1 auto; justify-content: center; border-bottom: 1px solid var(--line); font-size: 10.5px; padding: 5px 7px 4px; gap: 5px; }
  .tab-num { font-size: 9px; padding: 0 2px; }
  .tab-count { font-size: 9px; }
  table.key-table { min-width: 0; }
  table.key-table th:nth-child(3), table.key-table td:nth-child(3) { display: none; }
  table.key-table th, table.key-table td { padding: 5px 6px; }
  .key-wrap { overflow-x: hidden; }
  .topbar { padding: 7px 10px; gap: 6px; }
  .brand { gap: 8px; }
  .brand-title { font-size: 15px; }
  .brand-sub { font-size: 9.5px; white-space: normal; }
  .logo { grid-template-columns: repeat(5, 5px); grid-auto-rows: 5px; gap: 1.5px; padding: 4px; }
  .logo-cell { width: 5px; height: 5px; }
  .top-meta { justify-content: flex-start; }
  .meta-chip { font-size: 10px; padding: 2px 6px; }
  .btn.pause-btn { min-width: 0; }
  .tabs { padding: 4px 10px 0; }
  .tab { font-size: 11px; padding: 5px 8px 4px; gap: 5px; }
  .statusbar { padding: 4px 10px; font-size: 10px; }
  .stat { padding: 1px 5px; gap: 4px; }
  .stat b { font-size: 11px; }
  .viewport { padding: 8px 10px 12px; }
  .view { gap: 8px; }
  fieldset.frame { padding: 9px 9px 10px; }
  fieldset.frame > legend { font-size: 10px; letter-spacing: .08em; padding: 0 5px; margin-left: 2px; white-space: normal; }
  .phase-segments { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .seg-title { font-size: 12px; }
  .phase-totals { width: 100%; }
  .search-wrap { flex-basis: 100%; max-width: none; }
  .controls-note { margin-left: 0; white-space: normal; }
  .keyhints { padding: 4px 10px; gap: 3px 8px; font-size: 9.5px; }
  .table-wrap { max-height: 330px; }
  .overview-view .workers-frame .table-wrap { max-height: 250px; }
  .overview-view .feed-scroll { max-height: 280px; }
  .agents-view .table-wrap, .activity-view .table-wrap, .files-view .table-wrap { max-height: 330px; }
  .tasks-view .list-scroll, .plan-view .list-scroll, .help-view .list-scroll { max-height: 300px; }
  table.tui { font-size: 13px; }
  table.tui th { font-size: 9.5px; padding: 5px 6px; }
  table.tui td { padding: 5px 6px; }
  .kv-grid { grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); }
  .kv-grid.worker-kv { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .objective { font-size: 12.5px; }
  .backdrop { padding: 8px; align-items: stretch; }
  .modal { width: 100%; max-height: calc(100dvh - 16px); }
  .modal-head { padding: 10px; }
  .modal-title { font-size: 14px; }
  .modal-body { padding: 10px; }
  .toast { right: 10px; left: 10px; bottom: 48px; max-width: none; }
}
@media (max-width: 460px) {
  .live-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .mini-event { grid-template-columns: 52px 58px minmax(0, 1fr); gap: 4px; padding: 4px; }
  .item-row { padding: 6px; gap: 6px; }
  .insp-title { font-size: 14px; }
  .tabs { padding-left: 8px; padding-right: 8px; }
  .statusbar, .keyhints { padding-left: 8px; padding-right: 8px; }
  .viewport { padding-left: 8px; padding-right: 8px; }
}
`;

module.exports = { shell, css: CSS, client, INTERVAL_DEFAULT, INTERVAL_MIN, INTERVAL_MAX };
