'use strict';

// The web monitor's static UI: the HTML shell, the monitor-demo.html
// stylesheet and the client script that renders the read-only snapshot.
// Everything here is static text: project data is fetched from
// /api/snapshot and every dynamic value is HTML-escaped in the client.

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
.status-badge.fs-failed, .status-badge.ts-failed { color: var(--coral); border-color: rgba(255,125,125,.5); background: rgba(255,125,125,.06); }
.status-badge.ps-queued, .status-badge.ts-queued, .status-badge.ps-pending { color: var(--muted); border-color: var(--line); }
.status-badge.ts-review, .status-badge.ps-in-progress { color: var(--lav); border-color: rgba(185,168,255,.42); }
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
.file-note.note-failed { border-left-color: var(--coral); color: #f0b3b3; background: rgba(255,125,125,.05); }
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

const CLIENT_JS = String.raw`(function () {
  'use strict';

  var VIEW_IDS = ['overview', 'agents', 'activity', 'files', 'plan', 'tasks', 'help'];
  var VIEW_LABELS = { overview: 'Overview', agents: 'Agents', activity: 'Activity', files: 'Files', plan: 'Plan', tasks: 'Tasks', help: 'Help' };
  var LOGO_PATTERN = ['10001', '11011', '10101', '10001', '10001', '10001', '10001'];
  var INTERVAL_DEFAULT = 1000;
  var ACTIVITY_PAGE = 80;
  var SCROLL_SETTLE_MS = 250;

  var HELP_TOPICS = [
    {
      id: 'keys', tag: 'KEYS', title: 'Keyboard reference',
      summary: 'Every global shortcut, what it does, and when a search field takes priority.',
      html: ''
    },
    {
      id: 'data', tag: 'DATA', title: 'Live snapshot and polling',
      summary: 'How the browser reads the project snapshot and what each view shows.',
      html: '<p>The monitor reads the project through a single read-only endpoint, <code>GET /api/snapshot</code>, served by the local Node process on loopback only. The browser polls it on the interval advertised in the page metadata.</p>' +
        '<h4>What is real</h4><ul class="bullets"><li>Phases, tasks, agents, runs, activity, files and warnings come from the project records.</li>' +
        '<li>Phase progress is derived from the status of the tasks that belong to that phase.</li>' +
        '<li>Pause freezes the browser polling only; the next request still reads the records fresh.</li></ul>' +
        '<div class="note">The server binds to 127.0.0.1, rejects foreign Host headers and accepts GET and HEAD only.</div>'
    },
    {
      id: 'sources', tag: 'SOURCES', title: 'Sources and boundaries',
      summary: 'Which project files feed the monitor and what it never shows.',
      html: '<p>The snapshot is assembled from <code>.maestro/project/</code> (state, phases, tasks, plan), task contracts and briefs under <code>.maestro/evidence/</code>, <code>.maestro/audit/changes.jsonl</code>, <code>.maestro/session/</code> and run logs under <code>.maestro/evidence/&lt;phase&gt;/&lt;task&gt;/run/</code>.</p>' +
        '<h4>Read-only</h4><p>The monitor writes nothing: no project file, no home file and no cache. It never shows message bodies, tool arguments, command lines or token values; paths outside the project are refused and reported as warnings.</p>'
    },
    {
      id: 'safety', tag: 'SAFETY', title: 'Security and display rules',
      summary: 'Loopback binding, strict CSP, Host validation and escaped output.',
      html: '<p>The HTTP server is bound to <code>127.0.0.1</code> only, requires a loopback <code>Host</code> header and sends a strict Content-Security-Policy with no inline scripts or styles. Every dynamic value is HTML-escaped before it reaches the page.</p>' +
        '<div class="note warn">Missing or unreadable project files appear as warnings; a partial project still renders what it can read.</div>'
    }
  ];

  var state = {
    view: 'overview',
    snap: null,
    error: null,
    fetchedAt: null,
    loading: false,
    paused: false,
    follow: true,
    onlyActive: false,
    pins: {},
    q: { workers: '', activity: '', files: '', plan: '', tasks: '', help: '' },
    filter: { workerType: 'all', activity: 'all', files: 'all', plan: 'all', tasks: 'all' },
    sel: { workers: null, events: null, files: null, plan: null, tasks: null, help: 'keys' },
    stack: [],
    modal: null,
    helpOpen: false,
    activityLimit: ACTIVITY_PAGE,
    scroll: {},
    lastRowClick: null,
    toastTimer: null,
    feedTop: false,
    needScroll: false,
    lastScrollAt: 0,
    scrollTimer: null,
    pendingRender: false,
    lastOverlayHtml: '',
    regions: {},
    dataKey: null,
    renderedKey: null,
    renderedHead: '',
    renderedError: null
  };

  function intervalMs() {
    if (typeof document === 'undefined') return INTERVAL_DEFAULT;
    var meta = document.querySelector('meta[name="maestro-interval"]');
    var v = meta ? Number(meta.getAttribute('content')) : INTERVAL_DEFAULT;
    if (!isFinite(v) || v < 250 || v > 10000) return INTERVAL_DEFAULT;
    return v;
  }

  function pad2(n) { return String(n).padStart(2, '0'); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function str(v) { return v == null ? '' : String(v); }
  function safeLabel(v) { return str(v).toUpperCase(); }
  function cls(v) { return str(v).toLowerCase().replace(/[^a-z0-9_-]/g, ''); }
  function fmtNum(n) { var v = Number(n); return isNaN(v) ? '0' : v.toLocaleString('en-US'); }
  function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, Number(n) || 0)); }
  function unique(list) { var out = []; list.forEach(function (x) { if (out.indexOf(x) < 0) out.push(x); }); return out; }

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtTime(ts) {
    if (!ts) return '--:--:--';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return String(ts).slice(0, 12);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function fmtDateTime(ts) {
    if (!ts) return '—';
    var d = new Date(ts);
    if (isNaN(d.getTime())) return String(ts);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
  }
  function clockDateTimeText() { return S().generatedAt ? fmtDateTime(S().generatedAt) : 'waiting'; }
  function clockTimeText() { return S().generatedAt ? fmtTime(S().generatedAt) : 'waiting'; }
  function footerStateText() {
    return (state.paused ? 'PAUSED' : 'LIVE') + ' \u00b7 FOLLOW ' + (state.follow ? 'ON' : 'OFF') + ' \u00b7 ' + clockTimeText();
  }
  function updateClocks() {
    var dt = clockDateTimeText();
    var ft = footerStateText();
    var i;
    var clocks = document.querySelectorAll('[data-clock]');
    for (i = 0; i < clocks.length; i++) clocks[i].textContent = dt;
    var footers = document.querySelectorAll('[data-footer-clock]');
    for (i = 0; i < footers.length; i++) footers[i].textContent = ft;
  }
  function fmtDur(ms) {
    if (ms == null || ms === '' || isNaN(Number(ms))) return '—';
    var sec = Math.max(0, Math.floor(Number(ms) / 1000));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    return h > 0 ? (h + 'h ' + pad2(m) + 'm') : (pad2(m) + ':' + pad2(s));
  }
  function baseName(p) {
    var s = str(p).replace(/[\\/]+$/, '');
    var parts = s.split(/[\\/]/);
    return parts[parts.length - 1] || s;
  }

  /* -------------------------------------------------------------------------
     SNAPSHOT ACCESS
  ------------------------------------------------------------------------- */
  function snapshotDataKey(snap) {
    if (!snap || typeof snap !== 'object') return '';
    var copy = {};
    for (var k in snap) {
      if (Object.prototype.hasOwnProperty.call(snap, k) && k !== 'generatedAt') copy[k] = snap[k];
    }
    try { return JSON.stringify(copy); } catch (err) { return ''; }
  }
  function activityHeadKey(snap) {
    var list = arr(snap && snap.activity);
    var head = list[0];
    if (!head) return list.length + '|';
    return list.length + '|' + str(head.ts) + '|' + str(head.actor) + '|' + str(head.tool) + '|' + str(head.kind) + '|' + str(head.stage);
  }
  function S() { return state.snap || {}; }
  function phasesList() { return arr(S().phases); }
  function tasksList() { return arr(S().tasks); }
  function agentsList() { return arr(S().agents); }
  function runsList() { return arr(S().runs); }
  function activityList() { return arr(S().activity); }
  function filesList() { return arr(S().files); }
  function warningsList() { return arr(S().warnings); }
  function architecture() { var a = S().architecture; return a && typeof a === 'object' ? a : {}; }
  function planInfo() { var p = S().plan; return p && typeof p === 'object' ? p : {}; }
  function helpTopics() { return HELP_TOPICS; }
  function findHelp(id) { for (var i = 0; i < HELP_TOPICS.length; i++) if (HELP_TOPICS[i].id === id) return HELP_TOPICS[i]; return null; }

  function findPhase(id) {
    var list = phasesList();
    for (var i = 0; i < list.length; i++) if (str(list[i].id) === str(id)) return list[i];
    return null;
  }
  function findTask(id) {
    var list = tasksList();
    for (var i = 0; i < list.length; i++) if (str(list[i].id) === str(id)) return list[i];
    return null;
  }
  function findAgent(id) {
    var list = agentsList();
    for (var i = 0; i < list.length; i++) if (str(list[i].id) === str(id)) return list[i];
    return null;
  }
  function findAgentByActor(actor) {
    var list = agentsList();
    for (var i = 0; i < list.length; i++) {
      if (str(list[i].actor) === str(actor) || str(list[i].id) === str(actor)) return list[i];
    }
    return null;
  }
  function findFile(path) {
    var list = filesList();
    for (var i = 0; i < list.length; i++) if (str(list[i].path) === str(path)) return list[i];
    return null;
  }
  function findRun(id) {
    var list = runsList();
    for (var i = 0; i < list.length; i++) {
      if (str(list[i].runId) === str(id) || str(list[i].dir) === str(id)) return list[i];
    }
    return null;
  }
  function eventKey(ev) {
    if (!ev) return '';
    return [str(ev.ts), str(ev.actor), str(ev.tool), arr(ev.paths).join(','), str(ev.stage), str(ev.kind), ev.live ? 'live' : 'history'].join('|');
  }
  function findEvent(key) {
    var list = activityList();
    for (var i = 0; i < list.length; i++) if (eventKey(list[i]) === key) return list[i];
    return null;
  }

  /* -------------------------------------------------------------------------
     STATUS CLASSIFICATION
  ------------------------------------------------------------------------- */
  function isDone(status) { return /^(done|completed|complete|closed|archived|verified|ok)$/i.test(str(status)); }
  function isActiveStatus(status) { return /^(in_progress|in-progress|running|executing|active|review|in_review)$/i.test(str(status)); }
  function phaseClass(status) {
    if (isDone(status)) return 'done';
    if (isActiveStatus(status)) return 'active';
    return 'queued';
  }
  function taskClass(status) {
    var s = cls(status);
    if (isDone(status)) return 'done';
    if (s === 'running' || s === 'in_progress' || s === 'in-progress' || s === 'executing') return 'running';
    if (s === 'review' || s === 'in_review') return 'review';
    if (s === 'failed' || s === 'error' || s === 'blocked') return 'failed';
    if (s === 'waiting' || s === 'queued' || s === 'pending') return 'queued';
    return s || 'unknown';
  }
  function agentType(a) { return a && a.type === 'delegate' ? 'delegate' : 'agent'; }
  function isRunningAgent(a) { return !!a && (str(a.status) === 'running' || a.active === true); }
  function isPinned(a) { return !!(a && state.pins[str(a.id)]); }
  function fileStatus(f) { return f && f.ok === false ? 'failed' : 'edited'; }

  function phaseStats(phase) {
    var list = tasksList().filter(function (t) { return str(t.phase) === str(phase.id); });
    var done = list.filter(function (t) { return isDone(t.status); }).length;
    var active = list.filter(function (t) { return isActiveStatus(t.status); }).length;
    var pct = list.length ? Math.round((done / list.length) * 100) : (isDone(phase.status) ? 100 : 0);
    return { total: list.length, done: done, active: active, pct: clamp(pct, 0, 100), tasks: list };
  }
  function overallProgress() {
    var list = phasesList();
    if (!list.length) return 0;
    var sum = list.reduce(function (acc, p) { return acc + phaseStats(p).pct; }, 0);
    return Math.round(sum / list.length);
  }
  function runningCounts() {
    var agents = 0;
    var delegates = 0;
    agentsList().forEach(function (a) {
      if (!isRunningAgent(a)) return;
      if (agentType(a) === 'delegate') delegates += 1;
      else agents += 1;
    });
    return { agents: agents, delegates: delegates, total: agents + delegates };
  }
  function sortedAgents() {
    var rank = { running: 0, idle: 1, stale: 2, interrupted: 3, failed: 4, finished: 5, unknown: 6 };
    return agentsList().slice().sort(function (a, b) {
      var pa = Number(isPinned(a));
      var pb = Number(isPinned(b));
      if (pa !== pb) return pb - pa;
      var ra = rank[str(a.status)] == null ? 7 : rank[str(a.status)];
      var rb = rank[str(b.status)] == null ? 7 : rank[str(b.status)];
      if (ra !== rb) return ra - rb;
      return str(a.id).localeCompare(str(b.id));
    });
  }
  function taskScopeText(task) {
    if (!task) return '';
    return [arr(task.scope).join(' '), arr(task.outOfScope).map(function (o) { return str(o && o.path); }).join(' '), arr(task.verification).join(' ')].join(' ');
  }
  function filesForTask(task) {
    if (!task) return [];
    var text = taskScopeText(task);
    if (!text) return [];
    return filesList().filter(function (f) { return text.indexOf(str(f.path)) >= 0; });
  }
  function agentsForTask(task) {
    if (!task) return [];
    return agentsList().filter(function (a) { return str(a.taskId) === str(task.id); });
  }

  /* -------------------------------------------------------------------------
     VISIBLE LISTS AND SELECTION
  ------------------------------------------------------------------------- */
  function selKeyForView(view) {
    if (view === 'activity') return 'events';
    if (view === 'plan') return 'plan';
    if (view === 'files') return 'files';
    if (view === 'tasks') return 'tasks';
    if (view === 'help') return 'help';
    return 'workers';
  }
  function agentHay(a) {
    var t = findTask(a.taskId);
    var p = t ? findPhase(t.phase) : findPhase(a.phase);
    return [a.id, a.actor, a.engine, a.type, a.status, a.taskId, a.phase, a.model, a.host, a.source, a.run,
      a.lastStage, a.lastTool && a.lastTool.tool, a.lastTool && a.lastTool.path,
      t ? t.objective : '', p ? p.title : ''].join(' ').toLowerCase();
  }
  function visibleAgents(view) {
    var q = str(state.q.workers).trim().toLowerCase();
    var typeFilter = state.filter.workerType;
    return sortedAgents().filter(function (a) {
      if (view === 'agents' && state.onlyActive && !isRunningAgent(a)) return false;
      if (view === 'agents' && typeFilter !== 'all' && agentType(a) !== typeFilter) return false;
      if (!q) return true;
      return agentHay(a).indexOf(q) >= 0;
    });
  }
  function eventHay(ev) {
    var a = findAgentByActor(ev.actor);
    var t = a ? findTask(a.taskId) : null;
    return [eventKey(ev), ev.ts, ev.actor, ev.tool, arr(ev.paths).join(' '), ev.stage, ev.kind, ev.source, ev.run, ev.host,
      a ? a.engine : '', a ? a.taskId : '', t ? t.objective : ''].join(' ').toLowerCase();
  }
  function visibleEvents() {
    var q = str(state.q.activity).trim().toLowerCase();
    var filter = state.filter.activity;
    return activityList().filter(function (ev) {
      if (filter !== 'all' && str(ev.kind) !== filter) return false;
      if (!q) return true;
      return eventHay(ev).indexOf(q) >= 0;
    });
  }
  function fileHay(f) {
    var actors = arr(f.history).map(function (h) { return str(h.actor) + ' ' + str(h.tool); }).join(' ');
    return [f.path, f.actor, f.tool, f.ts, fileStatus(f), f.edits, actors].join(' ').toLowerCase();
  }
  function visibleFiles() {
    var q = str(state.q.files).trim().toLowerCase();
    var filter = state.filter.files;
    return filesList().filter(function (f) {
      if (filter !== 'all' && fileStatus(f) !== filter) return false;
      if (!q) return true;
      return fileHay(f).indexOf(q) >= 0;
    });
  }
  function phaseHay(p) {
    var st = phaseStats(p);
    return [p.id, p.title, p.status, p.file, p.objective, arr(p.scope).join(' '), arr(p.outOfScope).join(' '),
      arr(p.verification).join(' '), arr(p.acceptanceTests).join(' '), arr(p.ownedFiles).join(' '),
      arr(p.atomicTasks).join(' '), st.tasks.map(function (t) { return str(t.id) + ' ' + str(t.objective); }).join(' ')].join(' ').toLowerCase();
  }
  function visiblePhases() {
    var q = str(state.q.plan).trim().toLowerCase();
    var filter = state.filter.plan;
    return phasesList().filter(function (p) {
      if (filter !== 'all' && str(p.status) !== filter) return false;
      if (!q) return true;
      return phaseHay(p).indexOf(q) >= 0;
    });
  }
  function taskHay(t) {
    return [t.id, t.phase, t.status, t.implementer, t.objective, t.context, arr(t.scope).join(' '),
      arr(t.constraints).join(' '), arr(t.assumptions).join(' '), arr(t.verification).join(' '),
      t.expectedOutput, arr(t.completionCriteria).join(' '), arr(t.outOfScope).map(function (o) { return str(o && o.path); }).join(' '),
      t.brief && t.brief.path, t.brief && t.brief.text].join(' ').toLowerCase();
  }
  function visibleTasks() {
    var q = str(state.q.tasks).trim().toLowerCase();
    var filter = state.filter.tasks;
    return tasksList().filter(function (t) {
      if (filter !== 'all' && str(t.status) !== filter) return false;
      if (!q) return true;
      return taskHay(t).indexOf(q) >= 0;
    });
  }
  function topicHay(t) { return [t.id, t.tag, t.title, t.summary, t.html].join(' ').toLowerCase(); }
  function visibleTopics() {
    var q = str(state.q.help).trim().toLowerCase();
    return helpTopics().filter(function (t) { return !q || topicHay(t).indexOf(q) >= 0; });
  }
  function visibleForView(view) {
    if (view === 'overview') return visibleAgents('overview');
    if (view === 'agents') return visibleAgents('agents');
    if (view === 'activity') return visibleEvents();
    if (view === 'files') return visibleFiles();
    if (view === 'plan') return visiblePhases();
    if (view === 'tasks') return visibleTasks();
    if (view === 'help') return visibleTopics();
    return [];
  }
  function itemId(view, item) {
    if (view === 'files') return str(item.path);
    if (view === 'activity') return eventKey(item);
    return str(item.id);
  }
  function reconcileSelection() {
    var list = visibleForView(state.view);
    if (!list.length) return;
    var key = selKeyForView(state.view);
    var current = state.sel[key];
    var exists = false;
    for (var i = 0; i < list.length; i++) {
      if (itemId(state.view, list[i]) === current) { exists = true; break; }
    }
    if (!exists) state.sel[key] = itemId(state.view, list[0]);
  }
  function resetViewFilters(view) {
    view = view || state.view;
    if (view === 'overview' || view === 'agents') {
      state.q.workers = '';
      state.onlyActive = false;
      state.filter.workerType = 'all';
    } else if (view === 'activity') {
      state.q.activity = '';
      state.filter.activity = 'all';
      state.activityLimit = ACTIVITY_PAGE;
    } else if (view === 'files') {
      state.q.files = '';
      state.filter.files = 'all';
    } else if (view === 'plan') {
      state.q.plan = '';
      state.filter.plan = 'all';
    } else if (view === 'tasks') {
      state.q.tasks = '';
      state.filter.tasks = 'all';
    } else if (view === 'help') {
      state.q.help = '';
    }
  }
  function hasClearable() {
    if (state.view === 'overview') return !!(str(state.q.workers).trim() || state.onlyActive);
    if (state.view === 'agents') return !!(str(state.q.workers).trim() || state.onlyActive || state.filter.workerType !== 'all');
    if (state.view === 'activity') return !!(str(state.q.activity).trim() || state.filter.activity !== 'all');
    if (state.view === 'files') return !!(str(state.q.files).trim() || state.filter.files !== 'all');
    if (state.view === 'plan') return !!(str(state.q.plan).trim() || state.filter.plan !== 'all');
    if (state.view === 'tasks') return !!(str(state.q.tasks).trim() || state.filter.tasks !== 'all');
    if (state.view === 'help') return !!(str(state.q.help).trim());
    return false;
  }

  /* -------------------------------------------------------------------------
     MARKUP HELPERS
  ------------------------------------------------------------------------- */
  function logoHTML() {
    var cells = '';
    LOGO_PATTERN.forEach(function (row) {
      row.split('').forEach(function (ch) {
        cells += '<i class="logo-cell' + (ch === '1' ? ' on' : '') + '"></i>';
      });
    });
    return '<div class="logo" role="img" aria-label="Maestro Monitor 5x7 pixel equalizer M logo" data-testid="eq-logo">' + cells + '</div>';
  }
  function kv(k, v) {
    return '<div class="kv"><span class="k">' + esc(k) + '</span><span class="v">' + v + '</span></div>';
  }
  function typeBadge(type) {
    return type === 'delegate'
      ? '<span class="type-badge type-delegate">&#9671; CLI DELEGATE</span>'
      : '<span class="type-badge type-agent">&#9670; AGENT</span>';
  }
  function stateBadge(status) {
    var s = str(status).toLowerCase() || 'unknown';
    if (s === 'running') return '<span class="state state-running"><i class="run-dot" aria-hidden="true"></i>RUNNING</span>';
    return '<span class="state state-' + esc(cls(s)) + '"><span class="seq-dot" aria-hidden="true"></span>' + esc(s.toUpperCase()) + '</span>';
  }
  function statusBadge(prefix, status) {
    var c = cls(status) || 'unknown';
    return '<span class="status-badge ' + prefix + '-' + c + '">' + esc(safeLabel(status || 'unknown')) + '</span>';
  }
  function taskStatusBadge(status) { return statusBadge('ts', taskClass(status)); }
  function phaseStatusBadge(status) { return statusBadge('ps', phaseClass(status)); }
  function fileStatusBadge(status) { return statusBadge('fs', status === 'failed' ? 'failed' : 'edited'); }
  function kindBadge(kind) {
    return '<span class="kind-badge k-' + esc(cls(kind) || 'activity') + '">' + esc(safeLabel(kind || 'activity')) + '</span>';
  }
  function engineBadge(engine) {
    return '<span class="engine-badge">' + esc(str(engine) || 'unknown') + '</span>';
  }
  function linkBtn(type, id, label) {
    return '<button type="button" class="entity-link" data-link-type="' + esc(type) + '" data-link-id="' + esc(id) + '">' + esc(label) + '</button>';
  }
  function openRecordBtn(type, id, label) {
    return '<button type="button" class="btn btn-cyan" data-action="open-record" data-open-type="' + esc(type) + '" data-open-id="' + esc(id) + '">' + esc(label || 'OPEN RECORD') + ' <kbd>ENTER</kbd></button>';
  }
  function agentLink(actor) {
    var a = findAgentByActor(actor);
    if (a) return linkBtn('agent', a.id, str(actor));
    return esc(str(actor) || 'unknown');
  }
  function fileChip(f) {
    return '<button type="button" class="entity-chip" data-link-type="file" data-link-id="' + esc(f.path) + '" title="' + esc(f.path) + '"><span class="fid">FILE</span>' + esc(f.path) + '</button>';
  }
  function agentChip(a) {
    return '<button type="button" class="entity-chip" data-link-type="agent" data-link-id="' + esc(a.id) + '" title="' + esc(str(a.actor) + ' · ' + agentType(a) + ' · ' + str(a.engine)) + '"><span class="fid">' + esc(a.id) + '</span>' + esc(str(a.actor)) + '</button>';
  }
  function miniEventHTML(ev) {
    return '<button type="button" class="mini-event" data-link-type="event" data-link-id="' + esc(eventKey(ev)) + '"><span class="mini-time">' + esc(fmtTime(ev.ts)) + '</span>' + kindBadge(ev.kind) + '<span class="mini-msg">' + esc(str(ev.tool) + ' ' + arr(ev.paths).join(', ')) + '</span></button>';
  }
  function bulletList(items, className) {
    var list = arr(items);
    if (!list.length) return '';
    return '<ul class="bullets' + (className ? ' ' + className : '') + '">' + list.map(function (s) { return '<li>' + esc(typeof s === 'object' ? JSON.stringify(s) : s) + '</li>'; }).join('') + '</ul>';
  }
  function verificationList(items) {
    var list = arr(items);
    if (!list.length) return '';
    return '<ul class="bullets verification-list">' + list.map(function (s) { return '<li><code>' + esc(s) + '</code></li>'; }).join('') + '</ul>';
  }
  function emptyHTML(message) { return '<div class="empty">' + message + '</div>'; }
  function keyReferenceHTML() {
    var rows = [
      ['<kbd>1</kbd> - <kbd>7</kbd>', 'Switch directly to a numbered view (Overview, Agents, Activity, Files, Plan, Tasks, Help).', 'Global'],
      ['<kbd>&uarr;</kbd> / <kbd>&darr;</kbd>', 'Select the previous or next record in the active list.', 'Every view'],
      ['<kbd>Enter</kbd>', 'Open the selected record in the detail overlay.', 'Every view'],
      ['<kbd>Esc</kbd>', 'Close the overlay, clear search/filters, or go Back.', 'Global / search'],
      ['<kbd>/</kbd>', 'Focus the search field for the current view.', 'Every view'],
      ['<kbd>?</kbd>', 'Toggle the keyboard help overlay.', 'Global'],
      ['<kbd>Space</kbd>', 'Pause or resume snapshot polling.', 'Global'],
      ['<kbd>F</kbd>', 'Toggle Follow on the activity feed; OFF preserves scroll position.', 'Global'],
      ['<kbd>R</kbd>', 'Fetch a fresh snapshot immediately.', 'Global'],
      ['Click', 'Select a record, tab, phase segment, filter chip or linked entity.', 'Global'],
      ['Double-click', 'Open a record from an already selected row.', 'Rows']
    ];
    return '<div class="key-wrap"><table class="key-table" aria-label="Keyboard reference"><thead><tr><th>KEY</th><th>ACTION</th><th>SCOPE</th></tr></thead><tbody>' +
      rows.map(function (r) { return '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td><td class="dim">' + r[2] + '</td></tr>'; }).join('') +
      '</tbody></table></div>';
  }

  /* -------------------------------------------------------------------------
     SHELL
  ------------------------------------------------------------------------- */
  function tabCount(view) {
    if (view === 'agents') return fmtNum(agentsList().length);
    if (view === 'activity') return fmtNum(activityList().length);
    if (view === 'files') return fmtNum(filesList().length);
    if (view === 'plan') return fmtNum(phasesList().length);
    if (view === 'tasks') return fmtNum(tasksList().length);
    if (view === 'help') return fmtNum(helpTopics().length);
    return '';
  }
  function headerInnerHTML() {
    var a = architecture();
    var plan = planInfo();
    var host = str(S().host) || 'unknown';
    var project = baseName(S().root) || 'project';
    var archText = a.configured ? (str(a.status) || 'configured') + (a.mode ? ' / ' + str(a.mode) : '') : 'not configured';
    var gen = clockDateTimeText();
    return '<div class="brand">' + logoHTML() +
        '<div class="brand-copy">' +
          '<div class="brand-title">MAESTRO <span>MONITOR</span></div>' +
          '<div class="brand-sub">MAESTRO-SKILL <span class="slashes">//</span> READ-ONLY PROJECT VIEW <span class="slashes">//</span> <span class="demo-inline">LOOPBACK</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="top-meta">' +
        (state.error ? '<span class="pill warn" title="Last snapshot request failed">POLL ERROR</span>' : '<span class="pill" title="Live read-only snapshot">LIVE</span>') +
        '<span class="meta-chip"><span class="meta-k">PROJECT</span> ' + esc(project) + '</span>' +
        '<span class="meta-chip"><span class="meta-k">STATE</span> ' + esc(str(S().state) || 'unknown') + '</span>' +
        '<span class="meta-chip"><span class="meta-k">HOST</span> ' + esc(host) + '</span>' +
        '<span class="meta-chip"><span class="meta-k">PLAN</span> ' + esc(str(plan.status) || 'unknown') + '</span>' +
        '<span class="meta-chip"><span class="meta-k">ARCH</span> ' + esc(archText) + '</span>' +
        '<span class="meta-chip clock-chip" data-testid="live-clock"><span class="meta-k">SNAPSHOT</span> <b data-clock>' + esc(gen) + '</b></span>' +
        '<button type="button" class="btn" data-action="refresh" title="Fetch a fresh snapshot (R)">[R] REFRESH</button>' +
        '<button type="button" class="btn pause-btn" data-action="toggle-pause" data-testid="pause-btn" aria-pressed="' + (state.paused ? 'true' : 'false') + '" title="Pause or resume polling (Space)">' + (state.paused ? '&#9654; RESUME POLL' : '&#10074;&#10074; PAUSE POLL') + ' <kbd>SPACE</kbd></button>' +
      '</div>';
  }
  function headerHTML() {
    return '<header class="topbar">' + headerInnerHTML() + '</header>';
  }
  function tabsInnerHTML() {
    return VIEW_IDS.map(function (v, i) {
      var sel = state.view === v;
      var cnt = tabCount(v);
      return '<button type="button" role="tab" class="tab" data-tab="' + v + '" aria-selected="' + (sel ? 'true' : 'false') + '" aria-controls="viewport">' +
        '<span class="tab-num">' + (i + 1) + '</span><span>' + VIEW_LABELS[v] + '</span>' +
        (cnt ? '<span class="tab-count">' + cnt + '</span>' : '') + '</button>';
    }).join('');
  }
  function tabsHTML() {
    return '<nav class="tabs" role="tablist" aria-label="Monitor views">' + tabsInnerHTML() + '</nav>';
  }
  function statusInnerHTML() {
    var rc = runningCounts();
    var pinned = agentsList().filter(function (a) { return isPinned(a); }).length;
    var feedClass = state.error ? ' is-error' : state.paused ? ' is-paused' : '';
    var feedText = state.error ? 'POLL ERROR' : state.paused ? 'PAUSED' : 'LIVE';
    return '<span class="stat"><span class="stat-k">AGENTS</span><b>' + agentsList().length + '</b></span>' +
      '<span class="stat stat-agent"><span class="stat-k">AGENTS</span><b>' + rc.agents + '</b><span>RUNNING</span></span>' +
      '<span class="stat stat-delegate"><span class="stat-k">CLI DELEGATES</span><b>' + rc.delegates + '</b><span>RUNNING</span></span>' +
      '<span class="stat"><span class="stat-k">EVENTS</span><b>' + fmtNum(activityList().length) + '</b></span>' +
      '<span class="stat"><span class="stat-k">FILES</span><b>' + filesList().length + '</b></span>' +
      '<span class="stat"><span class="stat-k">TASKS</span><b>' + tasksList().length + '</b></span>' +
      '<span class="stat"><span class="stat-k">PHASES</span><b>' + phasesList().length + '</b></span>' +
      '<span class="stat stat-warn"><span class="stat-k">WARNINGS</span><b>' + warningsList().length + '</b></span>' +
      '<span class="stat stat-pin"><span class="stat-k">PINNED</span><b>' + pinned + '</b></span>' +
      '<span class="spacer"></span>' +
      '<span class="stat feed-stat' + feedClass + '" data-testid="feed-status"><i class="live-dot" aria-hidden="true"></i> FEED ' + feedText + '</span>' +
      '<span class="stat">FOLLOW <b data-testid="follow-status">' + (state.follow ? 'ON' : 'OFF') + '</b></span>' +
      '<span class="stat"><span class="stat-k">EVERY</span><b>' + intervalMs() + '</b> ms</span>';
  }
  function statusHTML() {
    return '<div class="statusbar" role="status" aria-label="Monitor telemetry">' + statusInnerHTML() + '</div>';
  }
  function footerInnerHTML() {
    return '<span class="hint"><kbd>1</kbd>-<kbd>7</kbd> views</span>' +
      '<span class="hint"><kbd>&uarr;</kbd><kbd>&darr;</kbd> select</span>' +
      '<span class="hint"><kbd>Enter</kbd> open</span>' +
      '<span class="hint"><kbd>Esc</kbd> back/clear</span>' +
      '<span class="hint"><kbd>/</kbd> search</span>' +
      '<span class="hint"><kbd>?</kbd> help</span>' +
      '<span class="hint"><kbd>Space</kbd> pause/resume</span>' +
      '<span class="hint"><kbd>F</kbd> follow</span>' +
      '<span class="hint"><kbd>R</kbd> refresh</span>' +
      '<span class="hint-spacer"></span>' +
      '<span class="hint-state' + (state.paused ? ' is-paused' : '') + '" data-footer-clock>' + esc(footerStateText()) + '</span>';
  }
  function footerHTML() {
    return '<footer class="keyhints" data-testid="keyhints" aria-label="Keyboard hints">' + footerInnerHTML() + '</footer>';
  }
  function searchHTML(key, placeholder) {
    return '<label class="search-wrap"><span class="search-icon" aria-hidden="true">/</span>' +
      '<input type="text" class="search-input" data-search="' + key + '" data-testid="search-input" value="' + esc(state.q[key] || '') + '" placeholder="' + esc(placeholder) + '" autocomplete="off" spellcheck="false" aria-label="' + esc(placeholder) + '"></label>';
  }
  function utilButtonsHTML() {
    var clearDisabled = !hasClearable();
    var backDisabled = state.stack.length === 0;
    return '<button type="button" class="btn" data-action="clear" data-testid="clear-btn"' + (clearDisabled ? ' disabled' : '') + ' title="Clear search and filters (Esc)">CLEAR</button>' +
      '<button type="button" class="btn" data-action="back" data-testid="back-btn"' + (backDisabled ? ' disabled' : '') + ' title="Return to the previous view">&#8592; BACK</button>';
  }
  function activeOnlyHTML() {
    var on = state.onlyActive;
    return '<button type="button" class="btn" data-action="toggle-active-only" data-testid="active-only-toggle" aria-pressed="' + (on ? 'true' : 'false') + '" title="Show only RUNNING agents">' + (on ? '&#9673; ACTIVE ONLY' : '&#9675; ACTIVE ONLY') + '</button>';
  }
  function filterChipsHTML(filterKey, options) {
    var cur = state.filter[filterKey];
    return '<div class="filter-chips" role="group" aria-label="' + esc(filterKey) + ' filter">' + options.map(function (o) {
      var on = cur === o.value;
      return '<button type="button" class="btn filter-chip' + (on ? ' is-on' : '') + '" data-action="set-filter" data-filter-key="' + esc(filterKey) + '" data-filter-value="' + esc(o.value) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(o.label) + '</button>';
    }).join('') + '</div>';
  }
  function liveStripHTML(mode, visibleCount) {
    var rc = runningCounts();
    var pinned = agentsList().filter(function (a) { return isPinned(a); }).length;
    return '<div class="live-strip">' +
      '<span class="live-pill agent"><i class="run-dot" aria-hidden="true"></i>AGENTS <b>' + rc.agents + '</b> RUNNING</span>' +
      '<span class="live-pill delegate">&#9671; CLI DELEGATES <b>' + rc.delegates + '</b> RUNNING</span>' +
      '<span class="live-pill pinned">&#9733; PINNED <b>' + pinned + '</b></span>' +
      '<span class="live-pill">SHOWING <b>' + visibleCount + '</b> / ' + agentsList().length + '</span>' +
    '</div>';
  }

  /* -------------------------------------------------------------------------
     ROW AND DETAIL BUILDERS
  ------------------------------------------------------------------------- */
  function eventRowHTML(ev, selected) {
    var key = eventKey(ev);
    var actor = str(ev.actor) || 'unknown';
    var paths = arr(ev.paths);
    var tone = ev.ok === false ? 'error' : ev.ok === true ? 'ok' : 'info';
    var resultText = ev.ok === true ? 'OK' : ev.ok === false ? 'FAILED' : '—';
    return '<tr class="event-row row' + (selected ? ' selected' : '') + '" data-row-type="event" data-row-id="' + esc(key) + '" aria-selected="' + (selected ? 'true' : 'false') + '">' +
      '<td class="time-cell">' + esc(fmtTime(ev.ts)) + '</td>' +
      '<td>' + kindBadge(ev.kind) + '</td>' +
      '<td><div class="worker-mini">' + esc(actor) + '</div><div class="cell-sub">' + esc(str(ev.stage) || (ev.live ? 'live intent' : 'recorded')) + '</div></td>' +
      '<td><div class="cell-main event-msg">' + esc(str(ev.tool) || '(no tool)') + ' <span class="dim">&middot; ' + esc(paths.join(', ') || '(no file)') + '</span></div><div class="cell-sub">' + esc(str(ev.source)) + '</div></td>' +
      '<td class="result-cell result-' + tone + '">' + esc(resultText) + '</td>' +
    '</tr>';
  }
  function eventsTableHTML(events, selectedKey) {
    var rows = events.map(function (ev) { return eventRowHTML(ev, eventKey(ev) === selectedKey); }).join('');
    if (!rows) rows = '<tr><td colspan="5">' + emptyHTML('NO EVENTS MATCH THE CURRENT SEARCH OR FILTER.') + '</td></tr>';
    return '<table class="tui events-table" aria-label="Activity"><thead><tr><th>TIME</th><th>KIND</th><th>ACTOR</th><th>TOOL / SOURCE</th><th>RESULT</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }
  function agentTableHTML(mode, visible, selectedId) {
    if (!visible.length) {
      return emptyHTML('NO AGENTS MATCH THE CURRENT SEARCH OR FILTER.<br><b>Press Esc</b> or click CLEAR to restore the roster.');
    }
    var agentsMode = mode === 'agents';
    var head = agentsMode
      ? '<tr><th></th><th>AGENT / TASK</th><th>TYPE</th><th>ENGINE</th><th>STATE</th><th>TOOL / STAGE</th><th>ELAPSED</th><th>PIN</th></tr>'
      : '<tr><th></th><th>AGENT / TASK</th><th>TYPE</th><th>ENGINE</th><th>STATE</th><th>LAST TOOL</th><th>ELAPSED</th></tr>';
    var rows = visible.map(function (a) {
      var selected = str(a.id) === str(selectedId);
      var task = findTask(a.taskId);
      var pinBtn = '<button type="button" class="btn pin-btn' + (isPinned(a) ? ' is-on' : '') + '" data-action="toggle-pin" data-agent-id="' + esc(str(a.id)) + '" aria-pressed="' + (isPinned(a) ? 'true' : 'false') + '" title="Pin agent first">&#9733;</button>';
      var html = '<tr class="worker-row row' + (selected ? ' selected' : '') + '" data-row-type="agent" data-row-id="' + esc(str(a.id)) + '" aria-selected="' + (selected ? 'true' : 'false') + '">' +
        '<td class="marker"><span class="sel-mark">' + (selected ? '&#9656;' : '') + '</span></td>' +
        '<td><div class="cell-main">' + (isPinned(a) ? '<span class="pin-star" title="Pinned agent">&#9733;</span>' : '') + esc(str(a.actor) || str(a.id)) + '</div><div class="cell-sub">' + esc(str(a.taskId) || 'no task') + (task ? ' &middot; ' + esc(str(task.objective).slice(0, 64)) : '') + '</div></td>' +
        '<td>' + typeBadge(agentType(a)) + '</td>' +
        '<td>' + engineBadge(a.engine) + '</td>' +
        '<td>' + stateBadge(a.status) + '</td>';
      if (agentsMode) {
        html += '<td><div class="cell-main">' + esc(str(a.lastTool && a.lastTool.tool) || '—') + (isRunningAgent(a) ? ' <span class="live-tag">LIVE</span>' : '') + '</div><div class="cell-sub">' + esc(str(a.lastStage) || str(a.lastTool && a.lastTool.path) || '') + '</div></td>' +
          '<td class="elapsed">' + esc(fmtDur(a.elapsedMs)) + '</td>' +
          '<td>' + pinBtn + '</td>';
      } else {
        html += '<td><div class="cell-main">' + esc(str(a.lastTool && a.lastTool.tool) || '—') + '</div><div class="cell-sub">' + esc(str(a.lastStage) || str(a.lastTool && a.lastTool.path) || '') + '</div></td>' +
          '<td class="elapsed">' + esc(fmtDur(a.elapsedMs)) + '</td>';
      }
      return html + '</tr>';
    }).join('');
    return '<div class="table-wrap" data-scroll="' + (agentsMode ? 'agents-workers' : 'overview-workers') + '">' +
      '<table class="tui workers-table' + (agentsMode ? ' agents-table' : '') + '" aria-label="Agents pinned first"><thead>' + head + '</thead><tbody>' + rows + '</tbody></table></div>';
  }
  function relatedRuns(a) {
    return runsList().filter(function (r) {
      return (a.taskId && str(r.task) === str(a.taskId)) ||
        (a.actor && str(r.actor) === str(a.actor)) ||
        (str(r.runId) === str(a.id));
    });
  }
  function agentDetailHTML(a, opts) {
    opts = opts || {};
    var modal = !!opts.modal;
    var task = findTask(a.taskId);
    var phase = task ? findPhase(task.phase) : findPhase(a.phase);
    var runs = relatedRuns(a);
    var recent = activityList().filter(function (ev) { return str(ev.actor) === str(a.actor) || str(ev.actor) === str(a.id); }).slice(0, 5);
    var running = isRunningAgent(a);
    var touched = filesList().filter(function (f) {
      if (str(f.actor) === str(a.actor)) return true;
      return arr(f.history).some(function (h) { return str(h.actor) === str(a.actor); });
    }).slice(0, 8);
    var parts = [];
    parts.push('<div class="insp-head"><div><div class="eyebrow">SELECTED ' + esc(agentType(a) === 'delegate' ? 'CLI DELEGATE' : 'AGENT') + '</div><div class="insp-title">' + esc(str(a.id)) + ' &middot; ' + esc(str(a.actor) || 'unknown actor') + '</div></div>' + (modal ? '' : openRecordBtn('agent', a.id)) + '</div>');
    parts.push('<div class="badge-line">' + typeBadge(agentType(a)) + stateBadge(a.status) + engineBadge(a.engine) + (isPinned(a) ? '<span class="pin-pill">&#9733; PINNED</span>' : '') + (a.stale ? '<span class="status-badge fs-warn">STALE</span>' : '') + '</div>');
    parts.push('<div class="kv-grid worker-kv">' +
      kv('TASK', task ? linkBtn('task', task.id, task.id) + ' <span class="dim">' + esc(str(task.objective).slice(0, 80) || 'no objective') + '</span>' : '<span class="dim">' + esc(str(a.taskId) || 'none') + '</span>') +
      kv('PHASE', phase ? linkBtn('phase', phase.id, 'Phase ' + phase.id + ' ' + str(phase.title)) : '<span class="dim">' + esc(str(a.phase) || 'none') + '</span>') +
      kv('ENGINE', engineBadge(a.engine)) +
      kv('STATUS', stateBadge(a.status)) +
      kv('STARTED', esc(fmtDateTime(a.startedAt))) +
      kv('ELAPSED', esc(fmtDur(a.elapsedMs)) + (running ? ' <span class="dim">LIVE</span>' : '')) +
      kv('MODEL', esc(str(a.model) || '—')) +
      kv('HOST', esc(str(a.host) || '—')) +
      kv('SOURCE', '<span class="path-text">' + esc(str(a.source) || '—') + '</span>') +
      kv('RUN', a.run ? linkBtn('run', str(a.runId || a.id), str(a.run)) : '<span class="dim">—</span>') +
      kv('EXIT', a.exit == null ? '<span class="dim">—</span>' : esc(String(a.exit))) +
      kv('LAST ACTION', esc(fmtDateTime(a.lastActionAt))) +
    '</div>');
    if (task) {
      parts.push('<div class="section"><div class="section-head"><span>OBJECTIVE</span><span class="dim">TASK-SCOPED</span></div><p class="objective">' + esc(str(task.objective) || 'No objective recorded.') + '</p></div>');
    }
    parts.push('<div class="section"><div class="section-head"><span>CURRENT TOOL</span><span class="' + (running ? 'run-label' : 'dim') + '">' + (running ? '&#9679; RUNNING' : '&#9675; IDLE') + '</span></div>' +
      '<div class="tool-row"><span class="tool-name">' + esc(str(a.lastTool && a.lastTool.tool) || '—') + '</span><span class="tool-label">' + esc(str(a.lastTool && a.lastTool.path) || '') + '</span></div>' +
      '<div class="section-sub">LAST STAGE: ' + esc(str(a.lastStage) || 'none') + '</div></div>');
    if (runs.length) {
      parts.push('<div class="section"><div class="section-head"><span>RUN RECORDS</span><span class="dim">' + runs.length + ' LINKED</span></div>' +
        runs.map(function (r) {
          return '<div class="task-link-card" role="presentation"><span>' + esc(str(r.runId)) + ' &middot; ' + esc(str(r.engine) || 'unknown') + ' &middot; ' + esc(str(r.dir)) + '</span>' +
            '<span class="task-card-side">' + taskStatusBadge(r.status) + (r.active ? ' <span class="live-tag">LIVE</span>' : '') + '</span></div>';
        }).join('') + '</div>');
    }
    if (touched.length) {
      parts.push('<div class="section"><div class="section-head"><span>LINKED FILES</span><span class="dim">' + touched.length + ' RECORDS</span></div><div class="chips">' + touched.map(fileChip).join('') + '</div></div>');
    }
    parts.push('<div class="section"><div class="section-head"><span>RECENT EVENTS</span><span class="dim">' + recent.length + ' LINKED</span></div>' +
      '<div class="mini-events">' + (recent.map(miniEventHTML).join('') || '<span class="dim">No events recorded for this actor yet.</span>') + '</div></div>');
    return parts.join('');
  }
  function eventInlineHTML(ev) {
    if (!ev) return '';
    var agent = findAgentByActor(ev.actor);
    var task = agent ? findTask(agent.taskId) : null;
    var phase = task ? findPhase(task.phase) : null;
    var tone = ev.ok === false ? 'error' : ev.ok === true ? 'ok' : 'info';
    return '<div class="inline-detail">' +
      '<div class="inline-head">' +
        '<div><span class="eyebrow">SELECTED EVENT</span> <span class="timestamp">' + esc(fmtDateTime(ev.ts)) + '</span> <span class="dim">&middot; ' + esc(str(ev.kind) || 'activity') + '</span></div>' +
        '<div class="inline-actions">' + openRecordBtn('event', eventKey(ev)) + linkBtn('event', eventKey(ev), 'OPEN IN ACTIVITY \u2192') + '</div>' +
      '</div>' +
      '<div class="inline-grid">' +
        '<div class="inline-cell"><span class="k">ACTOR</span><span>' + (agent ? linkBtn('agent', agent.id, str(ev.actor)) : esc(str(ev.actor))) + ' <span class="dim">&middot; ' + esc(ev.live ? 'LIVE INTENT' : str(ev.source) || 'RECORDED') + '</span></span></div>' +
        '<div class="inline-cell"><span class="k">TASK / PHASE</span><span>' + (task ? linkBtn('task', task.id, task.id) : '<span class="dim">unlinked</span>') + (phase ? ' <span class="dim">&middot; ' + linkBtn('phase', phase.id, 'Phase ' + phase.id) + '</span>' : '') + '</span></div>' +
        '<div class="inline-cell"><span class="k">TOOL</span><code>' + esc(str(ev.tool) || '(none)') + '</code></div>' +
        '<div class="inline-cell"><span class="k">PATHS</span><code>' + esc(arr(ev.paths).join(', ') || '(no file)') + '</code></div>' +
        '<div class="inline-cell wide"><span class="k">RESULT</span><code class="result-' + tone + '">' + esc(ev.ok === true ? 'OK' : ev.ok === false ? 'FAILED' : 'RECORDED') + ' &middot; ' + esc(str(ev.stage) || str(ev.kind) || 'activity') + '</code></div>' +
      '</div>' +
    '</div>';
  }
  function eventDetailHTML(ev, opts) {
    opts = opts || {};
    var modal = !!opts.modal;
    if (!ev) return emptyHTML('NO EVENT SELECTED');
    var agent = findAgentByActor(ev.actor);
    var task = agent ? findTask(agent.taskId) : null;
    var phase = task ? findPhase(task.phase) : null;
    var tone = ev.ok === false ? 'error' : ev.ok === true ? 'ok' : 'info';
    var list = visibleEvents();
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (eventKey(list[i]) === eventKey(ev)) { idx = i; break; }
    var paths = arr(ev.paths);
    var nav = modal ? '' : '<div class="insp-actions">' +
      '<button type="button" class="btn" data-action="event-newer"' + (idx <= 0 ? ' disabled' : '') + '>&uarr; NEWER</button>' +
      '<button type="button" class="btn" data-action="event-older"' + (idx < 0 || idx >= list.length - 1 ? ' disabled' : '') + '>&darr; OLDER</button>' +
      '<span class="dim">' + (idx >= 0 ? 'EVENT ' + (idx + 1) + ' OF ' + fmtNum(list.length) + ' IN FILTER' : 'SELECTED EVENT IS OUTSIDE CURRENT FILTER') + '</span>' +
    '</div>';
    return '<div class="insp-head"><div><div class="eyebrow">SELECTED EVENT</div><div class="insp-title">' + esc(str(ev.kind) || 'activity') + ' &middot; ' + esc(str(ev.tool) || 'tool') + '</div></div>' + (modal ? '' : openRecordBtn('event', eventKey(ev))) + '</div>' +
      '<div class="badge-line"><span class="timestamp">' + esc(fmtDateTime(ev.ts)) + '</span>' + kindBadge(ev.kind) + (ev.live ? '<span class="live-tag">LIVE INTENT</span>' : '') + '<span class="dim">' + esc(str(ev.source) || '') + '</span></div>' +
      '<div class="event-message">' + esc(str(ev.tool) || 'tool event') + ' on ' + esc(paths.join(', ') || '(no file)') + '</div>' +
      '<div class="kv-grid">' +
        kv('ACTOR', agent ? linkBtn('agent', agent.id, str(agent.actor) || str(agent.id)) + ' ' + typeBadge(agentType(agent)) : esc(str(ev.actor) || 'unknown')) +
        kv('ENGINE', engineBadge(agent ? agent.engine : '')) +
        kv('TASK', task ? linkBtn('task', task.id, task.id) + ' <span class="dim">' + esc(str(task.objective).slice(0, 60)) + '</span>' : '<span class="dim">—</span>') +
        kv('PHASE', phase ? linkBtn('phase', phase.id, 'Phase ' + phase.id + ' ' + str(phase.title)) : '<span class="dim">—</span>') +
        kv('STAGE', esc(str(ev.stage) || '—')) +
        kv('RESULT', esc(ev.ok === true ? 'OK' : ev.ok === false ? 'FAILED' : '—')) +
        kv('HOST', esc(str(ev.host) || '—')) +
        kv('RUN', ev.run ? linkBtn('run', str(ev.run), str(ev.run)) : '<span class="dim">—</span>') +
      '</div>' +
      '<div class="section"><div class="section-head"><span>PATHS</span><span class="dim">KEPT INSIDE THE PROJECT</span></div>' +
        '<div class="code-row"><code class="code path-text">' + esc(paths.join('\n') || '(no path)') + '</code>' +
        (paths.length ? '<div class="chips">' + paths.map(function (p) {
          var f = findFile(p);
          return f ? fileChip(f) : '<span class="dim path-text">' + esc(p) + '</span>';
        }).join('') + '</div>' : '') + '</div></div>' +
      '<div class="section"><div class="section-head"><span>RESULT</span><span class="result-' + tone + '">' + (ev.ok === false ? 'WARNING' : ev.ok === true ? 'OUTPUT' : 'RECORDED') + '</span></div>' +
        '<pre class="code result-code result-' + tone + '">' + esc(ev.ok === true ? 'OK · recorded change' : ev.ok === false ? 'FAILED · refused or failed attempt' : 'RECORDED · no pass/fail outcome') + '</pre></div>' +
      nav;
  }
  function fileRowHTML(f, selected) {
    var status = fileStatus(f);
    return '<tr class="file-row row' + (selected ? ' selected' : '') + '" data-row-type="file" data-row-id="' + esc(str(f.path)) + '" aria-selected="' + (selected ? 'true' : 'false') + '">' +
      '<td class="marker"><span class="sel-mark">' + (selected ? '&#9656;' : '') + '</span></td>' +
      '<td><div class="cell-main">' + esc(str(f.path)) + '</div><div class="cell-sub">' + esc(str(f.actor) || 'unknown actor') + ' &middot; ' + esc(str(f.tool) || 'unknown tool') + '</div></td>' +
      '<td class="elapsed">' + esc(String(f.edits || 0)) + '</td>' +
      '<td>' + esc(fmtDateTime(f.ts)) + '</td>' +
      '<td>' + fileStatusBadge(status) + '</td>' +
    '</tr>';
  }
  function fileDetailHTML(f, opts) {
    opts = opts || {};
    var modal = !!opts.modal;
    var history = arr(f.history).slice().reverse();
    var contributors = unique(arr(f.history).map(function (h) { return str(h.actor); }).filter(function (x) { return x; }));
    var agents = contributors.map(function (actor) { return findAgentByActor(actor); }).filter(function (x) { return !!x; });
    var related = activityList().filter(function (ev) { return arr(ev.paths).indexOf(str(f.path)) >= 0; }).slice(0, 6);
    var timeline = history.map(function (h) {
      var a = findAgentByActor(h.actor);
      var tone = h.ok === false ? 'error' : h.ok === true ? 'ok' : 'info';
      return '<li><div class="tl-head"><span>' + esc(fmtDateTime(h.ts)) + '</span><span>&middot;</span>' +
        (a ? linkBtn('agent', a.id, str(h.actor)) : esc(str(h.actor) || 'unknown')) +
        '<span class="dim">' + esc(str(h.tool) || 'tool') + '</span><span class="result-' + tone + '">' + esc(h.ok === true ? 'OK' : h.ok === false ? 'FAILED' : '—') + '</span></div>' +
        '<div class="tl-note">' + esc(str(h.tool) || 'edit') + ' by ' + esc(str(h.actor) || 'unknown actor') + '</div></li>';
    }).join('');
    return '<div class="insp-head"><div><div class="eyebrow">SELECTED FILE</div><div class="insp-title">' + esc(str(f.path)) + '</div></div>' + (modal ? '' : openRecordBtn('file', str(f.path))) + '</div>' +
      '<div class="badge-line">' + fileStatusBadge(fileStatus(f)) + '<span class="dim">LAST EDIT ' + esc(fmtDateTime(f.ts)) + '</span></div>' +
      '<div class="kv-grid">' +
        kv('EDITS', esc(String(f.edits || 0)) + ' RECORDED') +
        kv('LAST ACTOR', f.actor ? (findAgentByActor(f.actor) ? linkBtn('agent', findAgentByActor(f.actor).id, str(f.actor)) : esc(str(f.actor))) : '<span class="dim">—</span>') +
        kv('LAST TOOL', esc(str(f.tool) || '—')) +
        kv('STATUS', esc(fileStatus(f) === 'failed' ? 'failed attempt' : 'recorded edit')) +
      '</div>' +
      '<div class="file-note note-' + (fileStatus(f) === 'failed' ? 'failed' : 'new') + '">' + esc(fileStatus(f) === 'failed' ? 'The latest recorded change for this path has ok=false.' : 'Only in-project paths with a successful recorded change are listed.') + '</div>' +
      '<div class="section"><div class="section-head"><span>EDIT HISTORY</span><span class="dim">' + history.length + ' ENTRIES &middot; NEWEST FIRST</span></div>' +
        (timeline ? '<ol class="timeline">' + timeline + '</ol>' : '<span class="dim">No history entries.</span>') + '</div>' +
      '<div class="section"><div class="section-head"><span>CONTRIBUTOR AGENTS</span><span class="dim">' + agents.length + ' LINKED</span></div>' +
        '<div class="chips">' + (agents.map(agentChip).join('') || '<span class="dim">No known agents among the contributors.</span>') + '</div></div>' +
      '<div class="section"><div class="section-head"><span>RELATED EVENTS</span><span class="dim">' + related.length + ' RECENT</span></div>' +
        '<div class="mini-events">' + (related.map(miniEventHTML).join('') || '<span class="dim">No events reference this path yet.</span>') + '</div></div>';
  }
  function phaseDetailHTML(p, opts) {
    opts = opts || {};
    var modal = !!opts.modal;
    var st = phaseStats(p);
    var taskCards = st.tasks.map(function (t) {
      return '<button type="button" class="task-link-card" data-link-type="task" data-link-id="' + esc(t.id) + '">' +
        '<span><span class="tl-id">' + esc(str(t.id)) + '</span> &middot; ' + esc(str(t.objective).slice(0, 80) || 'task') + '</span>' +
        '<span class="task-card-side">' + taskStatusBadge(t.status) + '</span></button>';
    }).join('');
    var files = filesForTask({ scope: arr(p.ownedFiles), outOfScope: [], verification: [] }).slice(0, 12);
    return '<div class="insp-head"><div><div class="eyebrow">PHASE DOCUMENT</div><div class="insp-title">' + esc(str(p.id)) + ' &middot; ' + esc(str(p.title) || baseName(p.file) || 'phase') + '</div></div>' + (modal ? '' : openRecordBtn('phase', p.id)) + '</div>' +
      '<div class="badge-line">' + phaseStatusBadge(p.status) + '<span class="dim path-text">' + esc(str(p.file) || '') + '</span></div>' +
      '<div class="section"><div class="section-head"><span>PROGRESS</span><span class="mint">' + st.pct + '%</span></div>' +
        '<div class="meter"><i data-meter="' + st.pct + '"></i></div>' +
        '<div class="phase-counters"><span>' + st.total + ' TASKS</span><span>' + st.done + ' DONE</span><span>' + st.active + ' ACTIVE</span><span>' + Math.max(0, st.total - st.done - st.active) + ' OTHER</span></div></div>' +
      '<div class="section"><div class="section-head"><span>OBJECTIVE</span><span class="dim">PHASE CHARTER</span></div><p class="objective">' + esc(str(p.objective) || 'No objective recorded.') + '</p></div>' +
      (arr(p.scope).length ? '<div class="section"><div class="section-head"><span>SCOPE</span><span class="dim">' + arr(p.scope).length + ' ITEMS</span></div>' + bulletList(p.scope) + '</div>' : '') +
      (arr(p.outOfScope).length ? '<div class="section"><div class="section-head"><span>OUT OF SCOPE</span><span class="dim">' + arr(p.outOfScope).length + ' ITEMS</span></div>' + bulletList(p.outOfScope, 'constraint-list') + '</div>' : '') +
      (arr(p.verification).length ? '<div class="section"><div class="section-head"><span>VERIFICATION</span><span class="dim">TEXT ONLY</span></div>' + verificationList(p.verification) + '</div>' : '') +
      (arr(p.acceptanceTests).length ? '<div class="section"><div class="section-head"><span>ACCEPTANCE TESTS</span><span class="dim">' + arr(p.acceptanceTests).length + ' ITEMS</span></div>' + bulletList(p.acceptanceTests, 'check-list') + '</div>' : '') +
      (arr(p.ownedFiles).length ? '<div class="section"><div class="section-head"><span>OWNED FILES</span><span class="dim">' + arr(p.ownedFiles).length + ' ITEMS</span></div>' + bulletList(p.ownedFiles) + '</div>' : '') +
      (arr(p.atomicTasks).length ? '<div class="section"><div class="section-head"><span>ATOMIC TASKS</span><span class="dim">' + arr(p.atomicTasks).length + ' ITEMS</span></div>' + bulletList(p.atomicTasks) + '</div>' : '') +
      (arr(p.evidence).length ? '<div class="section"><div class="section-head"><span>EVIDENCE</span><span class="dim">' + arr(p.evidence).length + ' ITEMS</span></div>' + bulletList(p.evidence) + '</div>' : '') +
      '<div class="section"><div class="section-head"><span>LINKED TASKS</span><span class="dim">' + st.tasks.length + ' TASKS</span></div>' +
        (taskCards ? '<div class="task-stack">' + taskCards + '</div>' : '<span class="dim">No tasks belong to this phase.</span>') + '</div>' +
      (files.length ? '<div class="section"><div class="section-head"><span>REFERENCED FILES</span><span class="dim">' + files.length + ' RECORDS</span></div><div class="chips">' + files.map(fileChip).join('') + '</div></div>' : '');
  }
  function taskDetailHTML(t, opts) {
    opts = opts || {};
    var modal = !!opts.modal;
    var p = findPhase(t.phase);
    var agents = agentsForTask(t);
    var files = filesForTask(t);
    var review = t.review && typeof t.review === 'object' ? t.review : null;
    var returned = t.returned && typeof t.returned === 'object' ? t.returned : null;
    var parts = [];
    parts.push('<div class="insp-head"><div><div class="eyebrow">TASK RECORD</div><div class="insp-title">' + esc(str(t.id)) + ' &middot; ' + esc(str(t.status) || 'unknown') + '</div></div>' + (modal ? '' : openRecordBtn('task', t.id)) + '</div>');
    parts.push('<div class="badge-line">' + taskStatusBadge(t.status) + (t.implementer ? '<span class="status-badge fs-edited">' + esc(str(t.implementer)) + '</span>' : '') + (p ? '<span class="dim">PHASE ' + esc(str(p.id)) + ' ' + esc(str(p.title)) + '</span>' : '') + '</div>');
    parts.push('<p class="objective">' + esc(str(t.objective) || 'No objective recorded.') + '</p>');
    parts.push('<div class="kv-grid">' +
      kv('PHASE', p ? linkBtn('phase', p.id, p.id + ' ' + str(p.title)) : '<span class="dim">' + esc(str(t.phase) || '—') + '</span>') +
      kv('IMPLEMENTER', esc(str(t.implementer) || '—')) +
      kv('CONTRACT', '<span class="path-text">' + esc(str(t.contract && t.contract.path) || '—') + '</span>') +
      kv('BRIEF', '<span class="path-text">' + esc(str(t.brief && t.brief.path) || '—') + '</span>') +
      kv('EVIDENCE', '<span class="path-text">' + esc(str(t.evidence) || '—') + '</span>') +
      kv('AGENTS', esc(String(agents.length)) + ' LINKED') +
    '</div>');
    if (t.context) parts.push('<div class="section"><div class="section-head"><span>CONTEXT</span></div><p class="objective">' + esc(str(t.context)) + '</p></div>');
    if (arr(t.scope).length) parts.push('<div class="section"><div class="section-head"><span>SCOPE</span><span class="dim">' + arr(t.scope).length + ' ITEMS</span></div>' + bulletList(t.scope) + '</div>');
    if (arr(t.constraints).length) parts.push('<div class="section"><div class="section-head"><span>CONSTRAINTS</span><span class="dim">' + arr(t.constraints).length + ' RULES</span></div>' + bulletList(t.constraints, 'constraint-list') + '</div>');
    if (arr(t.assumptions).length) parts.push('<div class="section"><div class="section-head"><span>ASSUMPTIONS</span><span class="dim">' + arr(t.assumptions).length + ' ITEMS</span></div>' + bulletList(t.assumptions) + '</div>');
    if (arr(t.verification).length) parts.push('<div class="section"><div class="section-head"><span>VERIFICATION</span><span class="dim">TEXT ONLY &middot; NEVER RUN</span></div>' + verificationList(t.verification) + '</div>');
    if (t.expectedOutput) parts.push('<div class="section"><div class="section-head"><span>EXPECTED OUTPUT</span></div><p class="objective">' + esc(str(t.expectedOutput)) + '</p></div>');
    if (arr(t.completionCriteria).length) parts.push('<div class="section"><div class="section-head"><span>COMPLETION CRITERIA</span><span class="dim">' + arr(t.completionCriteria).length + ' ITEMS</span></div>' + bulletList(t.completionCriteria, 'check-list') + '</div>');
    if (arr(t.outOfScope).length) parts.push('<div class="section"><div class="section-head"><span>OUT OF SCOPE</span><span class="dim">' + arr(t.outOfScope).length + ' ITEMS</span></div><ul class="bullets constraint-list">' +
      arr(t.outOfScope).map(function (o) { return '<li>' + esc(str(o.path)) + (o.contract ? ' <span class="dim">(' + esc(str(o.contract)) + ')</span>' : '') + '</li>'; }).join('') + '</ul></div>');
    if (review) {
      parts.push('<div class="section"><div class="section-head"><span>REVIEW</span><span class="dim">RECORDED</span></div><div class="kv-grid">' +
        kv('DIFF', esc(str(review.diff) || '—')) +
        kv('VERIFY', esc(str(review.verify) || '—')) +
        kv('OUTCOME', esc(str(review.verifyOutcome) || '—')) +
        kv('INDEPENDENT', esc(str(review.independent) || '—')) +
        kv('REVIEWER', esc(str(review.reviewer) || '—')) +
      '</div></div>');
    }
    if (returned) {
      parts.push('<div class="section"><div class="section-head"><span>RETURNED</span><span class="dim">HANDOFF</span></div><div class="kv-grid">' +
        kv('VIA', esc(str(returned.via) || '—')) +
        kv('ACTOR', esc(str(returned.actor) || '—')) +
        kv('RUN', esc(str(returned.run) || '—')) +
        kv('REPORT', esc(str(returned.report) || '—')) +
      '</div></div>');
    }
    if (t.brief && t.brief.text) parts.push('<div class="section"><div class="section-head"><span>BRIEF</span><span class="dim path-text">' + esc(str(t.brief.path) || '') + '</span></div><pre class="code">' + esc(str(t.brief.text)) + '</pre></div>');
    if (agents.length) parts.push('<div class="section"><div class="section-head"><span>ASSIGNED AGENTS</span><span class="dim">' + agents.length + ' LINKED</span></div><div class="chips">' + agents.map(agentChip).join('') + '</div></div>');
    if (files.length) parts.push('<div class="section"><div class="section-head"><span>REFERENCED FILES</span><span class="dim">' + files.length + ' RECORDS</span></div><div class="chips">' + files.map(fileChip).join('') + '</div></div>');
    return parts.join('');
  }
  function topicDetailHTML(topic, opts) {
    opts = opts || {};
    var modal = !!opts.modal;
    if (!topic) return emptyHTML('NO HELP TOPIC SELECTED');
    var body = topic.id === 'keys' ? keyReferenceHTML() + '<div class="note">Search fields accept text while focused; press <kbd>Esc</kbd> to clear and leave the field, then global shortcuts resume.</div>' : topic.html;
    return '<div class="insp-head"><div><div class="eyebrow">HELP RECORD &middot; ' + esc(str(topic.tag)) + '</div><div class="insp-title">' + esc(str(topic.title)) + '</div></div>' + (modal ? '' : openRecordBtn('help', topic.id)) + '</div>' +
      '<div class="badge-line"><span class="status-badge fs-new">HELP TOPIC</span><span class="dim">TOPIC ' + esc(str(topic.id).toUpperCase()) + '</span></div>' +
      '<p class="help-summary">' + esc(str(topic.summary)) + '</p>' +
      '<div class="help-body">' + body + '</div>' +
      (modal ? '' : '<div class="insp-actions"><button type="button" class="btn btn-cyan" data-action="toggle-help">[?] OPEN KEYBOARD OVERLAY</button></div>');
  }

  /* -------------------------------------------------------------------------
     VIEWS
  ------------------------------------------------------------------------- */
  function phaseStripHTML() {
    var phases = phasesList();
    if (!phases.length) {
      return '<fieldset class="frame phase-strip"><legend>[ 01 / PHASE PROGRESS ]</legend>' + emptyHTML('NO PHASES RECORDED YET.') + '</fieldset>';
    }
    var overall = overallProgress();
    var counts = { done: 0, active: 0, other: 0 };
    phases.forEach(function (p) {
      if (isDone(p.status)) counts.done += 1;
      else if (isActiveStatus(p.status)) counts.active += 1;
      else counts.other += 1;
    });
    var doneTasks = tasksList().filter(function (t) { return isDone(t.status); }).length;
    var activeTasks = tasksList().filter(function (t) { return isActiveStatus(t.status); }).length;
    return '<fieldset class="frame phase-strip">' +
      '<legend>[ 01 / PHASE PROGRESS ]</legend>' +
      '<div class="panel-head">' +
        '<div class="panel-title"><b>PHASE SEGMENTS</b> &middot; DERIVED FROM ' + tasksList().length + ' LINKED TASKS &middot; <span class="mint">' + overall + '%</span> OVERALL</div>' +
        '<div class="phase-totals">' +
          '<span class="total-pill overall">OVERALL <b>' + overall + '%</b></span>' +
          '<span class="total-pill done">PHASES <b>' + counts.done + '</b> DONE</span>' +
          '<span class="total-pill active">PHASES <b>' + counts.active + '</b> ACTIVE</span>' +
          '<span class="total-pill">TASKS <b>' + tasksList().length + '</b></span>' +
          '<span class="total-pill done">DONE <b>' + doneTasks + '</b></span>' +
          '<span class="total-pill active">ACTIVE <b>' + activeTasks + '</b></span>' +
        '</div>' +
      '</div>' +
      '<div class="phase-segments">' + phases.map(function (p) {
        var st = phaseStats(p);
        var current = state.sel.plan === p.id;
        return '<button type="button" class="phase-seg' + (current ? ' is-current' : '') + '" data-action="open-phase" data-phase-id="' + esc(str(p.id)) + '" aria-label="Open phase ' + esc(str(p.id)) + ' in Plan">' +
          '<div class="seg-top"><span class="seg-code">' + esc(str(p.id)) + '</span><span class="seg-state status-' + phaseClass(p.status) + '">' + (isActiveStatus(p.status) ? '&#9679; ' : '') + esc(safeLabel(p.status) || 'UNKNOWN') + '</span></div>' +
          '<div class="seg-title">' + esc(str(p.title) || str(p.file) || ('Phase ' + str(p.id))) + '</div>' +
          '<div class="meter"><i data-meter="' + st.pct + '"></i></div>' +
          '<div class="seg-meta"><span><b>' + st.pct + '%</b></span><span>' + st.done + '/' + st.total + ' done</span><span>' + st.active + ' active</span></div>' +
        '</button>';
      }).join('') + '</div>' +
    '</fieldset>';
  }
  function currentAgentFor(visible) {
    var sel = state.sel.workers;
    for (var i = 0; i < visible.length; i++) if (str(visible[i].id) === str(sel)) return visible[i];
    if (visible.length) return visible[0];
    return sortedAgents()[0] || null;
  }
  function currentEventFor(visible) {
    var sel = state.sel.events;
    for (var i = 0; i < visible.length; i++) if (eventKey(visible[i]) === sel) return visible[i];
    if (visible.length) return visible[0];
    return activityList()[0] || null;
  }
  function overviewHTML() {
    var visible = visibleAgents('overview');
    var latest = activityList().slice(0, 30);
    var selAgent = currentAgentFor(visible);
    var selEvent = currentEventFor(visibleEvents());
    return '<div class="view overview-view" data-view="overview">' +
      phaseStripHTML() +
      '<div class="overview-main">' +
        '<fieldset class="frame workers-frame">' +
          '<legend>[ 02 / AGENTS &mdash; PINNED FIRST ]</legend>' +
          '<div class="controls">' + searchHTML('workers', 'Search agents, tasks, engines...') + activeOnlyHTML() + utilButtonsHTML() + '</div>' +
          liveStripHTML('overview', visible.length) +
          agentTableHTML('overview', visible, selAgent ? selAgent.id : null) +
        '</fieldset>' +
        '<fieldset class="frame inspector-frame">' +
          '<legend>[ SELECTED AGENT INSPECTOR ]</legend>' +
          '<div class="inspector inspector-scroll" data-testid="worker-inspector">' + (selAgent ? agentDetailHTML(selAgent) : emptyHTML('NO AGENT SELECTED.')) + '</div>' +
        '</fieldset>' +
      '</div>' +
      '<fieldset class="frame activity-panel">' +
        '<legend>[ 03 / LIVE ACTIVITY &mdash; FULL WIDTH ]</legend>' +
        '<div class="panel-head">' +
          '<div class="panel-title"><b>NEWEST FIRST</b> &middot; LATEST ' + latest.length + ' OF <b>' + fmtNum(activityList().length) + '</b> EVENTS &middot; <span class="mint">' + (state.paused ? 'POLL PAUSED' : 'POLLING EVERY ' + intervalMs() + ' ms') + '</span></div>' +
          '<div class="live-strip inline">' +
            '<button type="button" class="btn" data-action="toggle-follow" data-testid="follow-toggle" aria-pressed="' + (state.follow ? 'true' : 'false') + '" title="Toggle feed follow (F)">F FOLLOW: ' + (state.follow ? 'ON' : 'OFF') + '</button>' +
            '<button type="button" class="btn btn-cyan" data-tab="activity">ALL EVENTS &rarr;</button>' +
          '</div>' +
        '</div>' +
        '<div class="table-wrap feed-scroll" data-scroll="overview-events">' + eventsTableHTML(latest, selEvent ? eventKey(selEvent) : '') + '</div>' +
        '<div class="feed-detail">' + eventInlineHTML(selEvent) + '</div>' +
      '</fieldset>' +
    '</div>';
  }
  function agentsHTML() {
    var visible = visibleAgents('agents');
    var rc = runningCounts();
    var pinned = agentsList().filter(function (a) { return isPinned(a); }).length;
    var agentTotal = agentsList().filter(function (a) { return agentType(a) === 'agent'; }).length;
    var delegateTotal = agentsList().filter(function (a) { return agentType(a) === 'delegate'; }).length;
    var selAgent = currentAgentFor(visible);
    var runs = runsList();
    return '<div class="view agents-view" data-view="agents">' +
      '<fieldset class="frame controls-frame">' +
        '<legend>[ 02 / AGENTS &amp; CLI DELEGATES ]</legend>' +
        '<div class="live-tiles">' +
          '<div class="live-tile agent"><div class="lbl">&#9670; LIVE AGENTS</div><div class="val"><b>' + rc.agents + '</b><span>RUNNING</span></div><div class="sub">of ' + agentTotal + ' AGENT records</div></div>' +
          '<div class="live-tile delegate"><div class="lbl">&#9671; LIVE CLI DELEGATES</div><div class="val"><b>' + rc.delegates + '</b><span>RUNNING</span></div><div class="sub">of ' + delegateTotal + ' CLI DELEGATE records</div></div>' +
          '<div class="live-tile pinned"><div class="lbl">&#9733; PINNED</div><div class="val"><b>' + pinned + '</b><span>AGENTS</span></div><div class="sub">client-side pin order</div></div>' +
          '<div class="live-tile neutral"><div class="lbl">RUNS</div><div class="val"><b>' + runs.length + '</b><span>RECORDS</span></div><div class="sub">' + runs.filter(function (r) { return r.active; }).length + ' active now</div></div>' +
        '</div>' +
        '<div class="controls">' + searchHTML('workers', 'Search agents, tasks, engines...') + activeOnlyHTML() +
          filterChipsHTML('workerType', [{ value: 'all', label: 'ALL TYPES' }, { value: 'agent', label: 'AGENT' }, { value: 'delegate', label: 'CLI DELEGATE' }]) +
          utilButtonsHTML() + '</div>' +
      '</fieldset>' +
      '<div class="agents-main">' +
        '<fieldset class="frame table-frame">' +
          '<legend>[ AGENT BOARD / PINNED FIRST ]</legend>' +
          '<div class="panel-head"><div class="panel-title">SHOWING <b>' + visible.length + '</b> OF ' + agentsList().length + ' &middot; SORTED PINNED, THEN RUNNING &middot; SELECTION IS CYAN, RUNNING IS MINT</div></div>' +
          agentTableHTML('agents', visible, selAgent ? selAgent.id : null) +
        '</fieldset>' +
        '<fieldset class="frame inspector-frame">' +
          '<legend>[ SELECTED AGENT INSPECTOR ]</legend>' +
          '<div class="inspector inspector-scroll" data-testid="worker-inspector">' + (selAgent ? agentDetailHTML(selAgent) : emptyHTML('NO AGENT SELECTED.')) + '</div>' +
        '</fieldset>' +
      '</div>' +
    '</div>';
  }
  function activityKinds() {
    return unique(activityList().map(function (ev) { return str(ev.kind) || 'activity'; }));
  }
  function activityHTML() {
    var filtered = visibleEvents();
    var shown = filtered.slice(0, state.activityLimit);
    var remaining = filtered.length - shown.length;
    var selEv = currentEventFor(filtered);
    var kindOptions = [{ value: 'all', label: 'ALL KINDS' }].concat(activityKinds().map(function (k) { return { value: k, label: safeLabel(k) }; }));
    return '<div class="view activity-view" data-view="activity">' +
      '<fieldset class="frame controls-frame">' +
        '<legend>[ 03 / ACTIVITY STREAM ]</legend>' +
        '<div class="controls">' + searchHTML('activity', 'Search actors, tools, paths, sources...') +
          filterChipsHTML('activity', kindOptions) +
          '<button type="button" class="btn" data-action="toggle-follow" data-testid="follow-toggle" aria-pressed="' + (state.follow ? 'true' : 'false') + '" title="Toggle feed follow (F)">F FOLLOW: ' + (state.follow ? 'ON' : 'OFF') + '</button>' +
          utilButtonsHTML() + '</div>' +
        '<div class="stream-meta"><span>SHOWING <b>' + shown.length + '</b> OF <b>' + fmtNum(filtered.length) + '</b> MATCHING</span><span class="sep">/</span><span><b>' + fmtNum(activityList().length) + '</b> EVENTS TOTAL</span><span class="sep">/</span><span>NEWEST FIRST</span><span class="sep">/</span><span class="' + (state.paused ? 'amber' : 'mint') + '">FEED ' + (state.paused ? 'PAUSED' : 'LIVE') + '</span><span class="sep">/</span><span>FOLLOW ' + (state.follow ? 'ON' : 'OFF') + '</span></div>' +
      '</fieldset>' +
      '<div class="split-wide">' +
        '<fieldset class="frame list-frame">' +
          '<legend>[ EVENTS / ' + fmtNum(filtered.length) + ' MATCH ]</legend>' +
          (shown.length
            ? '<div class="table-wrap" data-scroll="activity-list">' + eventsTableHTML(shown, selEv ? eventKey(selEv) : '') + '</div>' +
              (remaining > 0 ? '<div class="load-more"><button type="button" class="btn" data-action="load-more">LOAD ' + Math.min(ACTIVITY_PAGE, remaining) + ' MORE (' + fmtNum(remaining) + ' REMAINING)</button></div>' : '')
            : emptyHTML('NO EVENTS MATCH THIS SEARCH OR KIND FILTER.<br><b>Press Esc</b> or click CLEAR to see the full stream.')) +
        '</fieldset>' +
        '<fieldset class="frame inspector-frame">' +
          '<legend>[ SELECTED EVENT INSPECTOR ]</legend>' +
          '<div class="inspector inspector-scroll" data-testid="event-inspector">' + (selEv ? eventDetailHTML(selEv) : emptyHTML('NO EVENT SELECTED')) + '</div>' +
        '</fieldset>' +
      '</div>' +
    '</div>';
  }
  function filesHTML() {
    var visible = visibleFiles();
    var sel = null;
    for (var i = 0; i < visible.length; i++) if (str(visible[i].path) === state.sel.files) { sel = visible[i]; break; }
    if (!sel && visible.length) sel = visible[0];
    var options = [{ value: 'all', label: 'ALL FILES' }, { value: 'edited', label: 'EDITED' }, { value: 'failed', label: 'FAILED' }];
    var rows = visible.map(function (f) { return fileRowHTML(f, sel && str(f.path) === str(sel.path)); }).join('');
    return '<div class="view files-view" data-view="files">' +
      '<fieldset class="frame controls-frame">' +
        '<legend>[ 04 / FILES &amp; EDIT HISTORIES ]</legend>' +
        '<div class="controls">' + searchHTML('files', 'Search file paths, actors, tools...') + filterChipsHTML('files', options) + utilButtonsHTML() + '</div>' +
        '<div class="stream-meta"><span>SHOWING <b>' + visible.length + '</b> OF <b>' + filesList().length + '</b> FILES</span><span class="sep">/</span><span>RECORDED EDITS ONLY</span></div>' +
      '</fieldset>' +
      '<div class="two-col">' +
        '<fieldset class="frame list-frame">' +
          '<legend>[ FILE RECORDS / ' + visible.length + ' ]</legend>' +
          (rows
            ? '<div class="table-wrap" data-scroll="files-list"><table class="tui files-table" aria-label="File records"><thead><tr><th></th><th>PATH / ACTOR</th><th>EDITS</th><th>LAST CHANGE</th><th>STATUS</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
            : emptyHTML('NO FILES MATCH THIS SEARCH OR STATUS FILTER.<br><b>Press Esc</b> or click CLEAR to restore the list.')) +
        '</fieldset>' +
        '<fieldset class="frame inspector-frame">' +
          '<legend>[ SELECTED FILE INSPECTOR ]</legend>' +
          '<div class="inspector inspector-scroll" data-testid="file-inspector">' + (sel ? fileDetailHTML(sel) : emptyHTML('NO FILE SELECTED')) + '</div>' +
        '</fieldset>' +
      '</div>' +
    '</div>';
  }
  function phaseOptions() {
    return [{ value: 'all', label: 'ALL PHASES' }].concat(unique(phasesList().map(function (p) { return str(p.status) || 'unknown'; })).map(function (s) { return { value: s, label: safeLabel(s) }; }));
  }
  function planHTML() {
    var visible = visiblePhases();
    var sel = findPhase(state.sel.plan);
    if (sel && visible.indexOf(sel) < 0) sel = null;
    if (!sel && visible.length) sel = visible[0];
    var rows = visible.map(function (p) {
      var st = phaseStats(p);
      var selected = sel && str(p.id) === str(sel.id);
      return '<div class="phase-row row item-row' + (selected ? ' selected' : '') + '" role="option" tabindex="-1" data-row-type="phase" data-row-id="' + esc(str(p.id)) + '" aria-selected="' + (selected ? 'true' : 'false') + '">' +
        '<span class="sel-mark">' + (selected ? '&#9656;' : '') + '</span>' +
        '<div class="row-main"><div class="cell-main">' + esc(str(p.id)) + ' &middot; ' + esc(str(p.title) || baseName(p.file) || 'phase') + '</div>' +
        '<div class="cell-sub">' + esc(str(p.status) || 'unknown') + ' &middot; ' + st.pct + '% &middot; ' + st.done + '/' + st.total + ' tasks done</div></div>' +
        '<div class="row-side">' + phaseStatusBadge(p.status) + '<span class="row-progress">' + st.active + ' active</span></div>' +
      '</div>';
    }).join('');
    return '<div class="view plan-view" data-view="plan">' +
      '<fieldset class="frame controls-frame">' +
        '<legend>[ 05 / PLAN &amp; PHASE DOCUMENTS ]</legend>' +
        '<div class="controls">' + searchHTML('plan', 'Search phase docs, objectives, tasks...') + filterChipsHTML('plan', phaseOptions()) + utilButtonsHTML() + '</div>' +
        '<div class="stream-meta"><span>SHOWING <b>' + visible.length + '</b> OF <b>' + phasesList().length + '</b> PHASES</span><span class="sep">/</span><span><b>' + tasksList().length + '</b> LINKED TASKS</span><span class="sep">/</span><span>PROGRESS IS DERIVED FROM TASK STATUS</span></div>' +
      '</fieldset>' +
      '<div class="two-col">' +
        '<fieldset class="frame list-frame">' +
          '<legend>[ PHASE INDEX / ' + visible.length + ' ]</legend>' +
          (visible.length
            ? '<div class="list-stack list-scroll" data-scroll="plan-list" role="listbox" aria-label="Phases">' + rows + '</div>'
            : emptyHTML('NO PHASES MATCH THIS SEARCH OR STATUS FILTER.<br><b>Press Esc</b> or click CLEAR to restore the phases.')) +
        '</fieldset>' +
        '<fieldset class="frame inspector-frame">' +
          '<legend>[ PHASE DOCUMENT ]</legend>' +
          '<div class="inspector inspector-scroll" data-testid="phase-inspector">' + (sel ? phaseDetailHTML(sel) : emptyHTML('NO PHASE SELECTED')) + '</div>' +
        '</fieldset>' +
      '</div>' +
      planDocHTML() +
    '</div>';
  }
  function planDocHTML() {
    var p = planInfo();
    return '<fieldset class="frame"><legend>[ PLAN DOCUMENT ]</legend>' +
      '<div class="panel-head"><div class="panel-title"><b>PLAN</b> &middot; <span class="mint">' + esc(safeLabel(p.status || 'unknown')) + '</span>' +
        (p.revision ? ' &middot; REVISION ' + esc(str(p.revision)) : '') +
        ' &middot; <span class="path-text">' + esc(str(p.path) || '.maestro/project/PLAN.md') + '</span></div></div>' +
      (p.text ? '<pre class="code">' + esc(str(p.text)) + '</pre>' : emptyHTML('NO PLAN DOCUMENT RECORDED.')) +
    '</fieldset>';
  }
  function taskOptions() {
    return [{ value: 'all', label: 'ALL' }].concat(unique(tasksList().map(function (t) { return str(t.status) || 'unknown'; })).map(function (s) { return { value: s, label: safeLabel(s) }; }));
  }
  function tasksHTML() {
    var visible = visibleTasks();
    var sel = findTask(state.sel.tasks);
    if (sel && visible.indexOf(sel) < 0) sel = null;
    if (!sel && visible.length) sel = visible[0];
    var rows = visible.map(function (t) {
      var selected = sel && str(t.id) === str(sel.id);
      return '<div class="task-row row item-row' + (selected ? ' selected' : '') + '" role="option" tabindex="-1" data-row-type="task" data-row-id="' + esc(str(t.id)) + '" aria-selected="' + (selected ? 'true' : 'false') + '">' +
        '<span class="sel-mark">' + (selected ? '&#9656;' : '') + '</span>' +
        '<div class="row-main"><div class="cell-main"><span class="tl-id">' + esc(str(t.id)) + '</span> <span class="dim">&middot;</span> ' + esc(str(t.objective).slice(0, 90) || 'task') + '</div>' +
        '<div class="cell-sub">PHASE ' + esc(str(t.phase) || '—') + (t.implementer ? ' &middot; ' + esc(str(t.implementer)) : '') + '</div></div>' +
        '<div class="row-side">' + taskStatusBadge(t.status) + '</div>' +
      '</div>';
    }).join('');
    return '<div class="view tasks-view" data-view="tasks">' +
      '<fieldset class="frame controls-frame">' +
        '<legend>[ 06 / TASKS &amp; EVIDENCE RECORDS ]</legend>' +
        '<div class="controls">' + searchHTML('tasks', 'Search task ids, objectives, contracts...') + filterChipsHTML('tasks', taskOptions()) + utilButtonsHTML() + '</div>' +
        '<div class="stream-meta"><span>SHOWING <b>' + visible.length + '</b> OF <b>' + tasksList().length + '</b> TASKS</span><span class="sep">/</span><span>CONTRACTS AND BRIEFS ARE READ-ONLY</span></div>' +
      '</fieldset>' +
      '<div class="two-col">' +
        '<fieldset class="frame list-frame">' +
          '<legend>[ TASK LEDGER / ' + visible.length + ' ]</legend>' +
          (visible.length
            ? '<div class="list-stack list-scroll" data-scroll="tasks-list" role="listbox" aria-label="Tasks">' + rows + '</div>'
            : emptyHTML('NO TASKS MATCH THIS SEARCH OR STATUS FILTER.<br><b>Press Esc</b> or click CLEAR to restore the ledger.')) +
        '</fieldset>' +
        '<fieldset class="frame inspector-frame">' +
          '<legend>[ SELECTED TASK RECORD ]</legend>' +
          '<div class="inspector inspector-scroll" data-testid="task-inspector">' + (sel ? taskDetailHTML(sel) : emptyHTML('NO TASK SELECTED')) + '</div>' +
        '</fieldset>' +
      '</div>' +
    '</div>';
  }
  function warningsHTML() {
    var list = warningsList();
    return '<fieldset class="frame warnings-frame" data-testid="warnings-banner">' +
      '<legend>[ ! SNAPSHOT WARNINGS &mdash; ' + list.length + ' ]</legend>' +
      (list.length
        ? '<div class="warning-grid">' + list.map(function (w) {
            return '<div class="warning-card"><span class="warn-mark">!</span><div><b>READ WARNING</b><p>' + esc(str(w)) + '</p></div></div>';
          }).join('') + '</div>'
        : '<div class="help-summary">No warnings: every project record the monitor reads was present and valid.</div>') +
    '</fieldset>';
  }
  function architectureHTML() {
    var a = architecture();
    var adrs = arr(a.pending_adrs);
    return '<fieldset class="frame"><legend>[ ARCHITECTURE / SETUP ]</legend>' +
      '<div class="kv-grid">' +
        kv('CONFIGURED', a.configured ? '<span class="mint">YES</span>' : '<span class="amber">NO</span>') +
        kv('STATUS', esc(str(a.status) || '—')) +
        kv('MODE', esc(str(a.mode) || '—')) +
        kv('VERSION', esc(str(a.version) || '—')) +
        kv('POLICY', esc(str(a.policy) || '—')) +
        kv('PROTECTION', a.protection === false ? '<span class="amber">off</span>' : a.protection === true ? '<span class="mint">on</span>' : esc(str(a.protection) || '—')) +
        kv('PATH', '<span class="path-text">' + esc(str(a.path) || '.maestro/setup') + '</span>') +
        kv('PENDING ADRs', esc(String(adrs.length))) +
      '</div>' +
      (adrs.length ? '<div class="section"><div class="section-head"><span>PROPOSED ADRs</span></div><ul class="bullets">' +
        adrs.map(function (x) { return '<li>' + esc(str(x.id) + ' ' + str(x.title)) + '</li>'; }).join('') + '</ul></div>' : '') +
    '</fieldset>';
  }
  function runsHTML() {
    var runs = runsList();
    return '<fieldset class="frame"><legend>[ RUN RECORDS / ' + runs.length + ' ]</legend>' +
      (runs.length
        ? '<div class="table-wrap"><table class="tui files-table" aria-label="Runs"><thead><tr><th>RUN</th><th>ENGINE</th><th>TASK</th><th>PHASE</th><th>STATUS</th><th>ACTIVE</th><th>EXIT</th><th>DIR</th><th>CALLS</th></tr></thead><tbody>' +
          runs.map(function (r) {
            return '<tr><td><div class="cell-main">' + esc(str(r.runId)) + '</div><div class="cell-sub">' + esc(str(r.actor) || '') + '</div></td>' +
              '<td>' + engineBadge(r.engine) + '</td>' +
              '<td>' + (r.task ? linkBtn('task', r.task, str(r.task)) : '<span class="dim">—</span>') + '</td>' +
              '<td>' + (r.phase ? linkBtn('phase', r.phase, 'Phase ' + str(r.phase)) : '<span class="dim">—</span>') + '</td>' +
              '<td>' + taskStatusBadge(r.status) + '</td>' +
              '<td>' + (r.active ? '<span class="mint">YES</span>' : '<span class="dim">no</span>') + '</td>' +
              '<td>' + (r.exit == null ? '<span class="dim">—</span>' : esc(String(r.exit))) + '</td>' +
              '<td><span class="path-text">' + esc(str(r.dir)) + '</span></td>' +
              '<td>' + esc(String(arr(r.calls).length)) + '</td></tr>';
          }).join('') + '</tbody></table></div>'
        : emptyHTML('NO RUN RECORDS YET.')) +
    '</fieldset>';
  }
  function helpHTML() {
    var visible = visibleTopics();
    var topic = findHelp(state.sel.help);
    if (topic && visible.indexOf(topic) < 0) topic = null;
    if (!topic && visible.length) topic = visible[0];
    var rows = visible.map(function (t) {
      var selected = topic && state.sel.help === t.id;
      return '<div class="help-row row item-row' + (selected ? ' selected' : '') + '" role="option" tabindex="-1" data-row-type="help" data-row-id="' + esc(t.id) + '" aria-selected="' + (selected ? 'true' : 'false') + '">' +
        '<span class="sel-mark">' + (selected ? '&#9656;' : '') + '</span>' +
        '<div class="row-main"><div class="cell-main">' + esc(t.title) + '</div><div class="cell-sub">' + esc(t.summary) + '</div></div>' +
        '<div class="row-side"><span class="status-badge fs-edited">' + esc(t.tag) + '</span></div>' +
      '</div>';
    }).join('');
    var session = S().session && typeof S().session === 'object' ? S().session : null;
    var transition = S().latestTransition && typeof S().latestTransition === 'object' ? S().latestTransition : null;
    return '<div class="view help-view" data-view="help">' +
      warningsHTML() +
      '<fieldset class="frame controls-frame">' +
        '<legend>[ 07 / HELP &amp; REFERENCES ]</legend>' +
        '<div class="controls">' + searchHTML('help', 'Search help topics, shortcuts, sources...') +
          '<button type="button" class="btn btn-cyan" data-action="toggle-help" data-testid="open-keyboard-help">[?] KEYBOARD OVERLAY</button>' +
          utilButtonsHTML() + '</div>' +
        '<div class="stream-meta"><span>SHOWING <b>' + visible.length + '</b> OF <b>' + helpTopics().length + '</b> TOPICS</span><span class="sep">/</span><span>WARNINGS STAY VISIBLE ABOVE EVERY TOPIC</span><span class="sep">/</span><span>PRESS <b>?</b> ANYWHERE FOR THE KEYBOARD OVERLAY</span></div>' +
      '</fieldset>' +
      '<div class="two-col help-main">' +
        '<fieldset class="frame list-frame">' +
          '<legend>[ HELP TOPICS / ' + visible.length + ' ]</legend>' +
          (visible.length
            ? '<div class="list-stack list-scroll" data-scroll="help-list" role="listbox" aria-label="Help topics">' + rows + '</div>'
            : emptyHTML('NO HELP TOPICS MATCH THIS SEARCH.<br><b>Press Esc</b> or click CLEAR to restore every topic.')) +
        '</fieldset>' +
        '<fieldset class="frame inspector-frame" data-testid="help-doc">' +
          '<legend>[ ' + (topic ? esc(topic.tag) + ' / ' + esc(topic.title.toUpperCase()) : 'HELP') + ' ]</legend>' +
          '<div class="inspector inspector-scroll" data-testid="help-inspector">' + (topic ? topicDetailHTML(topic) : emptyHTML('NO HELP TOPIC SELECTED')) + '</div>' +
        '</fieldset>' +
      '</div>' +
      '<div class="two-col">' +
        '<fieldset class="frame"><legend>[ SESSION &amp; HOST ]</legend><div class="kv-grid">' +
          kv('HOST', esc(str(S().host) || 'unknown')) +
          kv('HOST SOURCE', esc(str(S().hostSource) || '—')) +
          kv('DELEGATION', esc(str(S().delegation) || 'unknown')) +
          kv('STATE', esc(str(S().state) || 'unknown')) +
          kv('SESSION', session ? esc(fmtDateTime(session.startedAt)) + (session.closed ? ' <span class="dim">closed</span>' : ' <span class="mint">open</span>') : '<span class="dim">—</span>') +
          kv('LAST TRANSITION', transition ? esc(str(transition.from) + ' -> ' + str(transition.to)) : '<span class="dim">—</span>') +
        '</div>' +
        (transition && transition.ts ? '<div class="section"><div class="section-head"><span>LATEST TRANSITION</span><span class="dim">' + esc(fmtDateTime(transition.ts)) + '</span></div><div class="section-sub">' + esc(str(transition.to) + ' by ' + str(transition.actor || 'unknown')) + '</div></div>' : '') +
        '</fieldset>' +
        architectureHTML() +
      '</div>' +
      runsHTML() +
      '<fieldset class="frame"><legend>[ KEYBOARD REFERENCE ]</legend>' + keyReferenceHTML() + '</fieldset>' +
    '</div>';
  }
  function viewHTML() {
    if (!state.snap) {
      return '<div class="view ' + state.view + '-view" data-view="' + esc(state.view) + '">' +
        emptyHTML('READING THE PROJECT SNAPSHOT...<br><b>GET /api/snapshot</b>') +
      '</div>';
    }
    if (state.view === 'overview') return overviewHTML();
    if (state.view === 'agents') return agentsHTML();
    if (state.view === 'activity') return activityHTML();
    if (state.view === 'files') return filesHTML();
    if (state.view === 'plan') return planHTML();
    if (state.view === 'tasks') return tasksHTML();
    if (state.view === 'help') return helpHTML();
    return overviewHTML();
  }

  /* -------------------------------------------------------------------------
     OVERLAYS
  ------------------------------------------------------------------------- */
  function findRunByLink(id) {
    var list = runsList();
    for (var i = 0; i < list.length; i++) {
      if (str(list[i].runId) === str(id) || str(list[i].dir) === str(id)) return list[i];
    }
    return null;
  }
  function recordExists(type, id) {
    if (type === 'agent' || type === 'worker') return !!findAgent(id);
    if (type === 'event') return !!findEvent(id);
    if (type === 'file') return !!findFile(id);
    if (type === 'phase') return !!findPhase(id);
    if (type === 'task') return !!findTask(id);
    if (type === 'run') return !!findRunByLink(id);
    if (type === 'help') return !!findHelp(id);
    return false;
  }
  function recordTitle(type, id) {
    if (type === 'agent' || type === 'worker') { var a = findAgent(id); return a ? str(a.id) + ' · ' + (str(a.actor) || 'agent') : 'Agent record'; }
    if (type === 'event') { var e = findEvent(id); return e ? (str(e.kind) || 'activity') + ' · ' + (str(e.tool) || 'event') : 'Event record'; }
    if (type === 'file') return str(id) || 'File record';
    if (type === 'phase') { var p = findPhase(id); return p ? str(p.id) + ' · ' + (str(p.title) || 'phase') : 'Phase document'; }
    if (type === 'task') { var t = findTask(id); return t ? str(t.id) + ' · ' + str(t.status || 'task') : 'Task record'; }
    if (type === 'run') { var r = findRunByLink(id); return r ? str(r.runId) + ' · ' + (str(r.status) || 'run') : 'Run record'; }
    if (type === 'help') { var h = findHelp(id); return h ? h.title : 'Help topic'; }
    return 'Record';
  }
  function runDetailHTML(r) {
    return '<div class="inspector modal-detail">' +
      '<div class="insp-head"><div><div class="eyebrow">RUN RECORD</div><div class="insp-title">' + esc(str(r.runId)) + '</div></div></div>' +
      '<div class="badge-line">' + taskStatusBadge(r.status) + engineBadge(r.engine) + (r.active ? '<span class="live-tag">LIVE</span>' : '') + '</div>' +
      '<div class="kv-grid">' +
        kv('RUN ID', esc(str(r.runId))) +
        kv('ACTOR', esc(str(r.actor) || '—')) +
        kv('ENGINE', engineBadge(r.engine)) +
        kv('TASK', r.task ? linkBtn('task', r.task, str(r.task)) : '<span class="dim">—</span>') +
        kv('PHASE', r.phase ? linkBtn('phase', r.phase, 'Phase ' + str(r.phase)) : '<span class="dim">—</span>') +
        kv('STATUS', esc(str(r.status) || 'unknown')) +
        kv('STARTED', esc(fmtDateTime(r.startedAt))) +
        kv('ENDED', esc(fmtDateTime(r.endedAt))) +
        kv('EXIT', r.exit == null ? '<span class="dim">—</span>' : esc(String(r.exit))) +
        kv('HOST', esc(str(r.host) || '—')) +
        kv('DIR', '<span class="path-text">' + esc(str(r.dir)) + '</span>') +
      '</div>' +
      (arr(r.calls).length ? '<div class="section"><div class="section-head"><span>INTENDED TOOL CALLS</span><span class="dim">' + arr(r.calls).length + ' CALLS</span></div><div class="chips">' +
        arr(r.calls).slice(0, 20).map(function (c) { return '<span class="entity-chip"><span class="fid">' + esc(str(c.tool) || 'tool') + '</span>' + esc(arr(c.paths).join(', ') || '(no path)') + '</span>'; }).join('') + '</div></div>' : '') +
      (arr(r.outOfScope).length ? '<div class="section"><div class="section-head"><span>OUT OF SCOPE</span><span class="dim">' + arr(r.outOfScope).length + ' ITEMS</span></div><ul class="bullets constraint-list">' +
        arr(r.outOfScope).map(function (o) { return '<li>' + esc(str(o && o.path)) + '</li>'; }).join('') + '</ul></div>' : '') +
    '</div>';
  }
  function recordContentHTML(type, id) {
    if (!recordExists(type, id)) return '';
    if (type === 'agent' || type === 'worker') return '<div class="inspector modal-detail">' + agentDetailHTML(findAgent(id), { modal: true }) + '</div>';
    if (type === 'event') return '<div class="inspector modal-detail">' + eventDetailHTML(findEvent(id), { modal: true }) + '</div>';
    if (type === 'file') return '<div class="inspector modal-detail">' + fileDetailHTML(findFile(id), { modal: true }) + '</div>';
    if (type === 'phase') return '<div class="inspector modal-detail">' + phaseDetailHTML(findPhase(id), { modal: true }) + '</div>';
    if (type === 'task') return '<div class="inspector modal-detail">' + taskDetailHTML(findTask(id), { modal: true }) + '</div>';
    if (type === 'run') return runDetailHTML(findRunByLink(id));
    if (type === 'help') return '<div class="inspector modal-detail">' + topicDetailHTML(findHelp(id), { modal: true }) + '</div>';
    return '';
  }
  function recordModalHTML() {
    if (!state.modal) return '';
    var type = state.modal.type;
    var id = state.modal.id;
    var body = recordContentHTML(type, id);
    if (!body) return '';
    return '<div class="backdrop" data-backdrop="record">' +
      '<section class="modal record-modal" role="dialog" aria-modal="true" aria-label="' + esc(recordTitle(type, id)) + '" data-testid="record-modal">' +
        '<header class="modal-head"><div><div class="eyebrow">RECORD / ' + esc(safeLabel(type)) + '</div><div class="modal-title">' + esc(recordTitle(type, id)) + '</div></div>' +
        '<button type="button" class="btn modal-close" data-action="close-record" aria-label="Close record">&#10005; CLOSE <kbd>ESC</kbd></button></header>' +
        '<div class="modal-body">' + body + '</div>' +
      '</section>' +
    '</div>';
  }
  function helpOverlayHTML() {
    return '<div class="backdrop" data-backdrop="help">' +
      '<section class="modal key-modal" role="dialog" aria-modal="true" aria-label="Keyboard help" data-testid="keyboard-help">' +
        '<header class="modal-head"><div><div class="eyebrow">HELP / SHORTCUTS</div><div class="modal-title">KEYBOARD REFERENCE</div></div>' +
        '<button type="button" class="btn modal-close" data-action="toggle-help" aria-label="Close keyboard help">&#10005; CLOSE <kbd>ESC</kbd></button></header>' +
        '<div class="modal-body">' +
          '<p class="help-summary">A shortcut map for the live monitor. Global shortcuts are paused while a search field is focused; press <kbd>Esc</kbd> there to clear and leave the field.</p>' +
          keyReferenceHTML() +
          '<div class="warning-inline"><b>! READ-ONLY MONITOR</b> &middot; The page only reads <code>GET /api/snapshot</code>. Space pauses the browser polling, Enter opens the selected record, and a second click on an already selected row also opens it.</div>' +
        '</div>' +
      '</section>' +
    '</div>';
  }
  function applyMeters(root) {
    if (!root || !root.querySelectorAll) return;
    var els = root.querySelectorAll('[data-meter]');
    for (var i = 0; i < els.length; i++) {
      var v = clamp(els[i].getAttribute('data-meter'), 0, 100);
      els[i].style.width = v + '%';
    }
  }
  function renderOverlays() {
    var root = document.getElementById('overlay-root');
    if (!root) return;
    var next = state.helpOpen ? helpOverlayHTML() : state.modal ? recordModalHTML() : '';
    if (next === state.lastOverlayHtml) return;
    var prevBody = root.querySelector('.modal-body');
    var bodyTop = prevBody ? prevBody.scrollTop : 0;
    root.innerHTML = next;
    state.lastOverlayHtml = next;
    applyMeters(root);
    if (next && bodyTop) {
      var body = root.querySelector('.modal-body');
      if (body) body.scrollTop = bodyTop;
    }
  }
  function focusModalClose() {
    var btn = document.querySelector('.modal-close');
    if (btn) { try { btn.focus({ preventScroll: true }); } catch (err) { btn.focus(); } }
  }
  function openRecord(type, id) {
    if (!recordExists(type, id)) { showToast('RECORD NOT FOUND'); return; }
    state.modal = { type: type, id: id };
    state.helpOpen = false;
    renderOverlays();
    focusModalClose();
  }
  function closeRecord() { state.modal = null; renderOverlays(); }
  function closeOverlay() { state.helpOpen = false; state.modal = null; renderOverlays(); }
  function toggleHelpOverlay(force) {
    var want = typeof force === 'boolean' ? force : !state.helpOpen;
    if (want) { state.modal = null; state.helpOpen = true; }
    else state.helpOpen = false;
    renderOverlays();
    if (want) focusModalClose();
  }

  /* -------------------------------------------------------------------------
     RENDER PIPELINE
  ------------------------------------------------------------------------- */
  function captureFocusState() {
    var el = document.activeElement;
    if (!el || !el.getAttribute) return null;
    var key = el.getAttribute('data-search');
    if (!key) return null;
    var start = null;
    var end = null;
    try { start = el.selectionStart; end = el.selectionEnd; } catch (err) { start = null; end = null; }
    return { key: key, start: start, end: end };
  }
  function restoreFocusState(info) {
    if (!info) return;
    var el = document.querySelector('[data-search="' + info.key + '"]');
    if (!el) return;
    try {
      el.focus({ preventScroll: true });
      if (info.start != null && info.end != null) el.setSelectionRange(info.start, info.end);
    } catch (err) { /* focus race */ }
  }
  function captureScrollState() {
    var items = {};
    var list = document.querySelectorAll('[data-scroll]');
    for (var i = 0; i < list.length; i++) {
      var key = list[i].getAttribute('data-scroll');
      items[key] = { top: list[i].scrollTop || 0, left: list[i].scrollLeft || 0 };
    }
    var tables = [];
    var wraps = document.querySelectorAll('.table-wrap');
    for (var t = 0; t < wraps.length; t++) tables.push(wraps[t].scrollLeft || 0);
    state.scroll = {
      winX: typeof window.scrollX === 'number' ? window.scrollX : (window.pageXOffset || 0),
      winY: typeof window.scrollY === 'number' ? window.scrollY : (window.pageYOffset || 0),
      items: items,
      tables: tables
    };
  }
  function restoreScrollState() {
    var saved = state.scroll;
    if (!saved || !saved.items) return;
    if (typeof window.scrollTo === 'function') window.scrollTo(saved.winX, saved.winY);
    var list = document.querySelectorAll('[data-scroll]');
    for (var i = 0; i < list.length; i++) {
      var key = list[i].getAttribute('data-scroll');
      if (Object.prototype.hasOwnProperty.call(saved.items, key)) {
        var item = saved.items[key];
        list[i].scrollTop = item.top;
        list[i].scrollLeft = item.left;
      } else if (str(key).indexOf('view-scroll:') === 0) {
        list[i].scrollTop = 0;
        list[i].scrollLeft = 0;
      }
    }
    var wraps = document.querySelectorAll('.table-wrap');
    for (var t = 0; t < wraps.length && t < saved.tables.length; t++) wraps[t].scrollLeft = saved.tables[t];
  }
  function feedScrollerSelector() {
    if (state.view === 'overview') return '[data-scroll="overview-events"]';
    if (state.view === 'activity') return '[data-scroll="activity-list"]';
    return null;
  }
  function revealSelectedRow() {
    var map = {
      overview: ['[data-scroll="overview-workers"]', '.worker-row.selected'],
      agents: ['[data-scroll="agents-workers"]', '.worker-row.selected'],
      activity: ['[data-scroll="activity-list"]', '.event-row.selected'],
      files: ['[data-scroll="files-list"]', '.file-row.selected'],
      plan: ['[data-scroll="plan-list"]', '.phase-row.selected'],
      tasks: ['[data-scroll="tasks-list"]', '.task-row.selected'],
      help: ['[data-scroll="help-list"]', '.help-row.selected']
    };
    var pair = map[state.view];
    if (!pair) return;
    var scroller = document.querySelector(pair[0]);
    if (!scroller) return;
    var row = scroller.querySelector(pair[1]);
    if (!row || !row.scrollIntoView) return;
    try { row.scrollIntoView({ block: 'nearest' }); } catch (err) { /* ignore */ }
  }
  function mountShell(app) {
    var view = viewHTML();
    app.innerHTML = headerHTML() + tabsHTML() + statusHTML() +
      '<main class="viewport" id="viewport" data-scroll="view-scroll:' + esc(state.view) + '" tabindex="-1" role="tabpanel" aria-label="' + esc(VIEW_LABELS[state.view]) + ' view">' +
        view +
      '</main>' +
      footerHTML();
    state.regions = {
      header: headerInnerHTML(),
      tabs: tabsInnerHTML(),
      status: statusInnerHTML(),
      view: view,
      footer: footerInnerHTML()
    };
    applyMeters(app);
  }
  function patchRegion(el, key, nextHtml) {
    if (!el) return;
    if (state.regions[key] === nextHtml) return;
    if (el.innerHTML !== nextHtml) {
      el.innerHTML = nextHtml;
      applyMeters(el);
    }
    state.regions[key] = nextHtml;
  }
  function renderApp() {
    var focus = captureFocusState();
    captureScrollState();
    var app = document.getElementById('app');
    if (!app) return;
    if (app.querySelector('#viewport')) {
      patchRegion(app.querySelector('header.topbar'), 'header', headerInnerHTML());
      patchRegion(app.querySelector('nav.tabs'), 'tabs', tabsInnerHTML());
      patchRegion(app.querySelector('div.statusbar'), 'status', statusInnerHTML());
      var main = app.querySelector('#viewport');
      if (main) {
        var scrollKey = 'view-scroll:' + state.view;
        if (main.getAttribute('data-scroll') !== scrollKey) main.setAttribute('data-scroll', scrollKey);
        var aria = VIEW_LABELS[state.view] + ' view';
        if (main.getAttribute('aria-label') !== aria) main.setAttribute('aria-label', aria);
        patchRegion(main, 'view', viewHTML());
      }
      patchRegion(app.querySelector('footer.keyhints'), 'footer', footerInnerHTML());
    } else {
      mountShell(app);
    }
    restoreScrollState();
    restoreFocusState(focus);
    var feedSel = feedScrollerSelector();
    if (feedSel && state.follow && state.feedTop) {
      var feed = document.querySelector(feedSel);
      if (feed) {
        var fkey = feed.getAttribute('data-scroll');
        var saved = state.scroll && state.scroll.items ? state.scroll.items[fkey] : null;
        var prevTop = saved ? saved.top : 0;
        if (prevTop <= 16) feed.scrollTop = 0;
      }
    }
    state.feedTop = false;
    if (state.needScroll) {
      revealSelectedRow();
      state.needScroll = false;
    }
  }
  function renderAll() {
    renderApp();
    renderOverlays();
    state.renderedKey = state.dataKey;
    state.renderedHead = activityHeadKey(state.snap);
    state.renderedError = state.error;
    state.pendingRender = false;
  }
  function showToast(message) {
    var el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
    if (state.toastTimer) window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(function () { el.classList.remove('show'); }, 2300);
  }

  /* -------------------------------------------------------------------------
     NAVIGATION AND ACTIONS
  ------------------------------------------------------------------------- */
  function pushHistory(view) {
    if (state.stack[state.stack.length - 1] !== view) state.stack.push(view);
    if (state.stack.length > 30) state.stack.shift();
  }
  function switchView(view, opts) {
    opts = opts || {};
    if (VIEW_IDS.indexOf(view) < 0) return;
    var changed = state.view !== view;
    if (!opts.fromHistory && changed) pushHistory(state.view);
    state.view = view;
    state.modal = null;
    state.helpOpen = false;
    if (opts.select) {
      resetViewFilters(view);
      state.sel[selKeyForView(view)] = opts.select;
    }
    reconcileSelection();
    if (changed) state.needScroll = true;
    renderAll();
  }
  function goBack() {
    if (!state.stack.length) return;
    var prev = state.stack.pop();
    state.view = prev;
    state.modal = null;
    state.helpOpen = false;
    reconcileSelection();
    state.needScroll = false;
    renderAll();
    showToast('BACK \u2192 ' + VIEW_LABELS[prev].toUpperCase());
  }
  function navigateEntity(type, id) {
    if (type === 'run') {
      var run = findRunByLink(id);
      if (run && run.task) { switchView('tasks', { select: str(run.task) }); return; }
      switchView('agents');
      return;
    }
    var map = { agent: 'agents', worker: 'agents', event: 'activity', file: 'files', phase: 'plan', task: 'tasks', help: 'help' };
    var view = map[type];
    if (!view) return;
    switchView(view, { select: id });
  }
  function clearView() {
    resetViewFilters(state.view);
    reconcileSelection();
    renderApp();
    showToast('SEARCH AND FILTERS CLEARED');
  }
  function moveSelection(delta) {
    var list = visibleForView(state.view);
    if (!list.length) { showToast('NOTHING TO SELECT IN THE CURRENT FILTER'); return; }
    var key = selKeyForView(state.view);
    var cur = state.sel[key];
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (itemId(state.view, list[i]) === cur) { idx = i; break; }
    var next = idx < 0 ? (delta > 0 ? 0 : list.length - 1) : clamp(idx + delta, 0, list.length - 1);
    if (next === idx && idx >= 0) return;
    state.sel[key] = itemId(state.view, list[next]);
    if (state.view === 'activity' && next >= state.activityLimit) state.activityLimit = next + ACTIVITY_PAGE;
    state.needScroll = true;
    renderApp();
  }
  function moveEvent(delta) {
    var list = visibleEvents();
    if (!list.length) return;
    var cur = state.sel.events;
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (eventKey(list[i]) === cur) { idx = i; break; }
    if (idx < 0) idx = 0;
    var next = clamp(idx + delta, 0, list.length - 1);
    if (next === idx) return;
    state.sel.events = eventKey(list[next]);
    if (next >= state.activityLimit) state.activityLimit = next + ACTIVITY_PAGE;
    state.needScroll = true;
    renderApp();
  }
  function openSelectedRecord() {
    var view = state.view;
    if (view === 'overview' || view === 'agents') {
      if (state.sel.workers) openRecord('agent', state.sel.workers);
      return;
    }
    if (view === 'activity') {
      if (state.sel.events) openRecord('event', state.sel.events);
      return;
    }
    if (view === 'files') {
      if (state.sel.files) openRecord('file', state.sel.files);
      return;
    }
    if (view === 'plan') {
      if (state.sel.plan) openRecord('phase', state.sel.plan);
      return;
    }
    if (view === 'tasks') {
      if (state.sel.tasks) openRecord('task', state.sel.tasks);
      return;
    }
    if (view === 'help') {
      if (state.sel.help) openRecord('help', state.sel.help);
    }
  }
  function focusSearch() {
    var input = document.querySelector('[data-search]');
    if (!input) return;
    try { input.focus({ preventScroll: true }); input.setSelectionRange(input.value.length, input.value.length); } catch (err) { input.focus(); }
  }
  function togglePause() {
    state.paused = !state.paused;
    if (!state.paused) pollNow(false);
    renderApp();
    showToast(state.paused ? 'POLLING PAUSED' : 'POLLING RESUMED');
  }
  function toggleFollow() {
    state.follow = !state.follow;
    if (state.follow) state.feedTop = true;
    renderApp();
    showToast(state.follow ? 'FOLLOW ON · FEED PINNED TO NEWEST' : 'FOLLOW OFF · SCROLL POSITION PRESERVED');
  }
  function doAction(el) {
    var action = el.getAttribute('data-action');
    state.lastRowClick = null;
    if (action === 'open-phase') { navigateEntity('phase', el.getAttribute('data-phase-id')); return; }
    if (action === 'toggle-pin') {
      var aid = el.getAttribute('data-agent-id');
      if (aid) {
        if (state.pins[aid]) delete state.pins[aid]; else state.pins[aid] = true;
        reconcileSelection();
        renderApp();
        showToast(state.pins[aid] ? 'AGENT PINNED · ' + aid : 'AGENT UNPINNED · ' + aid);
      }
      return;
    }
    if (action === 'toggle-active-only') {
      state.onlyActive = !state.onlyActive;
      reconcileSelection();
      renderApp();
      showToast(state.onlyActive ? 'ACTIVE ONLY ON · RUNNING AGENTS' : 'ACTIVE ONLY OFF · FULL ROSTER');
      return;
    }
    if (action === 'clear') { clearView(); return; }
    if (action === 'back') { goBack(); return; }
    if (action === 'open-record') { openRecord(el.getAttribute('data-open-type'), el.getAttribute('data-open-id')); return; }
    if (action === 'close-record') { closeRecord(); return; }
    if (action === 'toggle-help') { toggleHelpOverlay(); return; }
    if (action === 'toggle-pause') { togglePause(); return; }
    if (action === 'toggle-follow') { toggleFollow(); return; }
    if (action === 'refresh') { pollNow(true); return; }
    if (action === 'set-filter') {
      var key = el.getAttribute('data-filter-key');
      var value = el.getAttribute('data-filter-value');
      if (key && Object.prototype.hasOwnProperty.call(state.filter, key)) {
        state.filter[key] = value;
        if (state.view === 'activity') state.activityLimit = ACTIVITY_PAGE;
        reconcileSelection();
        renderApp();
      }
      return;
    }
    if (action === 'load-more') {
      var before = state.activityLimit;
      state.activityLimit += ACTIVITY_PAGE;
      renderApp();
      showToast('LOADED ' + (state.activityLimit - before) + ' OLDER EVENTS');
      return;
    }
    if (action === 'event-newer') { moveEvent(-1); return; }
    if (action === 'event-older') { moveEvent(1); return; }
    showToast('UNKNOWN ACTION: ' + safeLabel(action || 'none'));
  }
  function rowKeyFor(type) {
    if (type === 'agent' || type === 'worker') return 'workers';
    if (type === 'event') return 'events';
    if (type === 'file') return 'files';
    if (type === 'phase') return 'plan';
    if (type === 'task') return 'tasks';
    if (type === 'help') return 'help';
    return null;
  }
  function handleRowClick(row) {
    var type = row.getAttribute('data-row-type');
    var id = row.getAttribute('data-row-id');
    if (!type || !id) return;
    var key = rowKeyFor(type);
    if (!key) return;
    var now = Date.now();
    var prev = state.lastRowClick;
    if (state.sel[key] === id && prev && prev.type === type && prev.id === id && (now - prev.t) < 520) {
      state.lastRowClick = null;
      openRecord(type === 'phase' ? 'phase' : type, id);
      return;
    }
    if (state.sel[key] !== id) {
      state.sel[key] = id;
      state.needScroll = false;
      renderApp();
    }
    state.lastRowClick = { type: type, id: id, t: now };
  }
  function handleEscape() {
    if (hasClearable()) { clearView(); return; }
    if (state.stack.length) { goBack(); return; }
    showToast('AT ROOT VIEW · NOTHING TO CLEAR OR GO BACK TO');
  }

  /* -------------------------------------------------------------------------
     EVENTS
  ------------------------------------------------------------------------- */
  function onClick(e) {
    var target = e.target;
    if (!target || !target.closest) return;
    if (target.classList && target.classList.contains('backdrop')) { closeOverlay(); return; }
    var tab = target.closest('[data-tab]');
    if (tab) { state.lastRowClick = null; switchView(tab.getAttribute('data-tab')); return; }
    var actionEl = target.closest('[data-action]');
    if (actionEl) { if (actionEl.disabled) return; doAction(actionEl); return; }
    var linkEl = target.closest('[data-link-type]');
    if (linkEl) { state.lastRowClick = null; navigateEntity(linkEl.getAttribute('data-link-type'), linkEl.getAttribute('data-link-id')); return; }
    var row = target.closest('[data-row-type]');
    if (row) { handleRowClick(row); return; }
  }
  function onDblClick(e) {
    var target = e.target;
    if (!target || !target.closest) return;
    var row = target.closest('[data-row-type]');
    if (!row) return;
    var type = row.getAttribute('data-row-type');
    var id = row.getAttribute('data-row-id');
    if (type && id) openRecord(type, id);
  }
  function onInput(e) {
    var el = e.target;
    if (!el || !el.getAttribute) return;
    var key = el.getAttribute('data-search');
    if (!key || !Object.prototype.hasOwnProperty.call(state.q, key)) return;
    state.q[key] = el.value;
    if (key === 'activity') state.activityLimit = ACTIVITY_PAGE;
    reconcileSelection();
    renderApp();
  }
  function onKeyDown(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    var key = e.key;
    if (state.helpOpen || state.modal) {
      if (key === 'Escape') { e.preventDefault(); closeOverlay(); return; }
      if (key === '?') {
        e.preventDefault();
        if (state.helpOpen) closeOverlay();
        else { state.modal = null; state.helpOpen = true; renderOverlays(); focusModalClose(); }
      }
      return;
    }
    var target = e.target;
    var tag = target && target.tagName ? target.tagName : '';
    var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    if (typing) {
      if (key === 'Escape') {
        e.preventDefault();
        if (hasClearable()) {
          clearView();
          var input = document.querySelector('[data-search]');
          if (input) input.blur();
        } else if (target.blur) target.blur();
        return;
      }
      if (key === 'Enter') { e.preventDefault(); if (target.blur) target.blur(); return; }
      return;
    }
    if (key === 'Escape') { e.preventDefault(); handleEscape(); return; }
    if (key === '?' || (key === '/' && e.shiftKey)) {
      e.preventDefault();
      if (!e.repeat) toggleHelpOverlay(true);
      return;
    }
    if (key === '/') {
      e.preventDefault();
      if (!e.repeat) focusSearch();
      return;
    }
    if (key === ' ' || key === 'Spacebar' || e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) togglePause();
      return;
    }
    if (key === 'ArrowUp') { e.preventDefault(); moveSelection(-1); return; }
    if (key === 'ArrowDown') { e.preventDefault(); moveSelection(1); return; }
    if (key === 'Enter') {
      if (tag === 'BUTTON' || tag === 'A') return;
      e.preventDefault();
      if (!e.repeat) openSelectedRecord();
      return;
    }
    if (key.length === 1) {
      var lower = key.toLowerCase();
      if (lower >= '1' && lower <= '7') {
        e.preventDefault();
        if (!e.repeat) switchView(VIEW_IDS[Number(lower) - 1]);
        return;
      }
      if (lower === 'f') { e.preventDefault(); if (!e.repeat) toggleFollow(); return; }
      if (lower === 'r') { e.preventDefault(); if (!e.repeat) pollNow(true); return; }
    }
  }
  function onKeyUp(e) {
    if (state.helpOpen || state.modal) return;
    if (e.key === ' ' || e.code === 'Space') {
      var target = e.target;
      var tag = target && target.tagName ? target.tagName : '';
      if (tag === 'BUTTON') e.preventDefault();
    }
  }

  /* -------------------------------------------------------------------------
     POLLING
  ------------------------------------------------------------------------- */
  function applyPendingState() {
    var head = activityHeadKey(state.snap);
    if (head !== state.renderedHead) state.feedTop = true;
    if (state.dataKey !== state.renderedKey || state.renderedError !== state.error) {
      reconcileSelection();
      renderAll();
    } else {
      updateClocks();
      state.renderedKey = state.dataKey;
      state.renderedHead = head;
      state.renderedError = state.error;
      state.feedTop = false;
      state.pendingRender = false;
    }
  }
  function noteScrollActivity() {
    state.lastScrollAt = Date.now();
    if (state.scrollTimer) window.clearTimeout(state.scrollTimer);
    state.scrollTimer = window.setTimeout(function () {
      state.scrollTimer = null;
      if (!state.pendingRender) return;
      state.pendingRender = false;
      applyPendingState();
    }, SCROLL_SETTLE_MS);
  }
  function pollNow(manual) {
    if (state.loading) return;
    state.loading = true;
    fetch('/api/snapshot', { cache: 'no-store', headers: { Accept: 'application/json' } })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.json();
      })
      .then(function (snap) {
        state.loading = false;
        var snapObj = snap && typeof snap === 'object' ? snap : {};
        state.snap = snapObj;
        state.error = null;
        state.fetchedAt = new Date();
        state.dataKey = snapshotDataKey(snapObj);
        if (!manual && (Date.now() - state.lastScrollAt) < SCROLL_SETTLE_MS) {
          state.pendingRender = true;
          return;
        }
        applyPendingState();
        if (manual) showToast('SNAPSHOT REFRESHED · ' + fmtTime(state.snap.generatedAt));
      })
      .catch(function (err) {
        state.loading = false;
        var msg = err && err.message ? err.message : 'snapshot request failed';
        if (state.error !== msg) {
          state.error = msg;
          renderAll();
          showToast('SNAPSHOT ERROR · ' + msg);
        }
      });
  }

  function init() {
    document.addEventListener('click', onClick);
    document.addEventListener('dblclick', onDblClick);
    document.addEventListener('input', onInput);
    document.addEventListener('scroll', noteScrollActivity, true);
    window.addEventListener('scroll', noteScrollActivity, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    renderAll();
    pollNow(false);
    window.setInterval(function () {
      if (!state.paused) pollNow(false);
    }, intervalMs());
    document.documentElement.setAttribute('data-ready', '1');
  }

  if (typeof document !== 'undefined') init();
})();
`;

module.exports = { shell, css: CSS, client: CLIENT_JS, INTERVAL_DEFAULT, INTERVAL_MIN, INTERVAL_MAX };
