import { DEBUG_PANEL_STYLE, DEBUG_UI_PATH, ENTRY_FONT_STYLES } from '@entropy/player';
import { ASK_FIELD_STYLE } from '../web/ask-style.ts';
import { CHART_WINDOW_STYLE } from '../web/chart-view.ts';
import { EXTRAS_DIALOG_STYLE } from '../web/extras.ts';

export interface PageOptions {
  name: string;
  quality: number;
  // Leave unset to use the project's speed.
  fps?: number;
  stats: boolean;
  reload: boolean;
  autoStart: boolean;
  boost: boolean;
  svg: boolean;
  kernel: boolean;
  stageWidth: number;
  stageHeight: number;
}

const STYLE = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { height: 100%; margin: 0; }
body {
  display: flex; flex-direction: column; background: #14161a; color: #e8eaed;
  font: 13px/1.5 system-ui, -apple-system, 'Segoe UI', 'Noto Sans KR', sans-serif;
}
body > header {
  display: flex; align-items: center; gap: 10px; padding: 8px 12px; flex-wrap: wrap;
  background: #1c1f24; border-bottom: 1px solid #2b2f36;
  box-sizing: border-box; padding-right: calc(12px + var(--debug-panel-width));
}
body > header .title { font-weight: 600; margin-right: auto; }
button {
  font: inherit; padding: 4px 12px; border-radius: 6px; border: 1px solid #3a3f47;
  background: #23272e; color: inherit; cursor: pointer;
}
button:hover { background: #2c313a; }
button.primary { background: #4f80ff; border-color: #4f80ff; color: #fff; }
label { display: flex; align-items: center; gap: 4px; white-space: nowrap; }
select, input[type=number] {
  font: inherit; background: #23272e; color: inherit; border: 1px solid #3a3f47;
  border-radius: 6px; padding: 3px 6px;
}
input[type=number] { width: 64px; }
/* Keep host size independent of the canvas to avoid ResizeObserver feedback loops. */
main {
  flex: 1; display: grid; min-height: 0;
  padding: 12px calc(12px + var(--debug-panel-width)) 34px 12px;
  transition: padding-right .15s ease-out;
}
#inspector-dock { display: none; min-width: 0; min-height: 0; }
#inspector-dock:has(> .entropy-inspector:not([hidden])) { display: block; }
main:has(#inspector-dock > .entropy-inspector:not([hidden])) {
  grid-template-columns: minmax(0, 1fr) clamp(315px, 38vw, 560px); gap: 12px;
}
#inspector-dock > .entropy-inspector { height: 100%; max-height: 100%; min-height: 0; margin: 0; }
.entropy-inspector {
  --inspector-scheme: dark; --inspector-surface: #1c2027; --inspector-text: #edf1f6;
  --inspector-muted: #abb3bf; --inspector-accent: #ff91c2; --inspector-line: #ffffff22;
  --inspector-soft: #ff91c21a;
}
@media (max-width: 850px) {
  main:has(#inspector-dock > .entropy-inspector:not([hidden])) {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) minmax(0, min(47vh, 340px));
    row-gap: 26px;
  }
}
#stage { min-width: 0; min-height: 0; position: relative; }
#entropy-cover {
  position: absolute; inset: 0; z-index: 2; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 12px; background: #00000059;
}
#entropy-cover[hidden] { display: none !important; }
#entropy-start {
  width: 88px; height: 88px; padding: 0; border: 0; border-radius: 50%;
  background: #fff; color: #4f80ff; cursor: pointer; display: grid;
  place-items: center; box-shadow: 0 6px 24px #0007;
  transition: transform .12s ease-out;
}
#entropy-start:hover { transform: scale(1.06); }
#entropy-start:disabled { opacity: .5; cursor: default; transform: none; }
#entropy-start svg { width: 40px; height: 40px; margin-left: 5px; fill: currentColor; }
.entropy-stage { position: relative; width: 100%; height: 100%; display: grid; place-items: center; }
.entropy-stage canvas { display: block; box-shadow: 0 8px 30px #0008; }
${ASK_FIELD_STYLE}
${CHART_WINDOW_STYLE}
${EXTRAS_DIALOG_STYLE}
.entropy-stats {
  position: absolute; right: 0; bottom: -22px; padding: 0 4px; border-radius: 4px;
  color: #8b93a1; font-size: 11px; font-variant-numeric: tabular-nums; pointer-events: none;
  white-space: nowrap;
}
.entropy-frame { position: relative; }
#entropy-error {
  position: absolute; inset: auto 12px 12px 12px; padding: 10px 12px; border-radius: 8px;
  background: #46161a; border: 1px solid #7d2b31; white-space: pre-wrap; display: none;
  max-height: 40vh; overflow: auto; font-family: ui-monospace, monospace;
}
${DEBUG_PANEL_STYLE}

#debug-panel {
  --debug-line: #ffffff1c; --debug-soft: #7093ff18;
  background: linear-gradient(180deg, #20242d 0, #191c23 110px); color: #eef1f7;
  box-shadow: -8px 0 30px #0007;
}
.debug-toggle-btn { border-color: #3a3f47; background: #23272e; }
.debug-toggle-btn:hover { background: #2c313a; }
`;

export function playerPage(options: PageOptions): string {
  const config = jsValue({
    quality: options.quality,
    fps: options.fps ?? null,
    showStats: options.stats,
    autoStart: options.autoStart,
    boost: options.boost,
    svg: options.svg,
    kernel: options.kernel,
    stageWidth: options.stageWidth,
    stageHeight: options.stageHeight,
  });
  const fonts = ENTRY_FONT_STYLES.map(
    (url) => `<link rel="stylesheet" href="${escapeHtml(url)}">`,
  ).join('\n');
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(options.name)} — entropy</title>
${fonts}
<style>${STYLE}</style>
<script type="importmap">
{"imports": {"pixi.js": "/vm/pixi.mjs", "dexie": "/vm/dexie.mjs", "ua-parser-js": "/vm/ua-parser.mjs"}}
</script>
</head>
<body>
<header>
  <span class="title">${escapeHtml(options.name)}</span>
  <button id="run" class="primary">시작</button>
  <button id="stop">정지</button>
  <label>화질
    <select id="quality">
      <option value="1">1×</option>
      <option value="2">2×</option>
      <option value="4">4×</option>
    </select>
  </label>
  <label>무대
    <input id="stage-w" type="number" min="16" max="4096" step="1">
    ×
    <input id="stage-h" type="number" min="16" max="4096" step="1">
    <button id="stage-apply">적용</button>
    <button id="stage-reset">480×270</button>
  </label>
  <button id="inspector-toggle" class="debug-toggle-btn" type="button" disabled>
    디버그 <span id="debug-badge" class="badge" hidden>0</span>
  </button>
</header>
<main>
  <div id="stage">
    <div id="entropy-cover" class="entropy-cover">
      <button id="entropy-start" type="button" title="시작하기" aria-label="시작하기" disabled>
        <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.6 3.1 12.9 8l-8.3 4.9Z"/></svg>
      </button>
    </div>
  </div>
  <div id="inspector-dock"></div>
</main>
<div id="entropy-error"></div>
<aside id="debug-panel" aria-hidden="true" data-shared-inspector></aside>

<script>
// Buffer early errors until the debug module loads.
(function () {
  const pending = [];
  let sink = null;
  window.entropyDebugSink = (receive) => {
    sink = receive;
    for (const item of pending.splice(0)) sink(item);
  };
  window.entropyReportError = function reportError(kind, error) {
    const item = {
      kind: String(kind),
      message: (error && error.message) || String(error),
      stack: (error && error.stack) || '',
      time: Date.now(),
    };
    if (sink) sink(item); else pending.push(item);
    fetch('/__log', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(item),
    }).catch(() => {});
  };
  // Use no-op hooks until the panel loads.
  window.entropyLayoutCanvas = () => {};
  window.entropyHighlightBlock = () => {};
  window.entropyRenderProjectDebug = () => {};
  window.entropyPatchEnvironmentBlocks = () => {};
  window.entropyOpenDetailedDebug = () => {};
})();
</script>
<script type="module" src="${DEBUG_UI_PATH}"></script>
<script type="module">
import { boot } from '/vm/web/boot.ts';
import { formatVmError } from '/vm/runtime/diagnostics.ts';
import { makeVmRuntime } from '/vm/web/debug.ts';
import { mountInspector } from '/vm/web/inspector.ts';

const config = ${config};
const errorBox = document.getElementById('entropy-error');
function showError(message) {
  errorBox.style.display = 'block';
  errorBox.textContent = message;
}
// ResizeObserver delivery warnings are not exceptions; leave them in the console.
const benign = (message) => /^ResizeObserver loop/.test(message);
window.addEventListener('error', (event) => {
  if (benign(String(event.message))) { console.warn(event.message); return; }
  showError(String(event.message));
  window.entropyReportError('실행 오류', event.error || new Error(event.message));
});
window.addEventListener('unhandledrejection', (event) => {
  showError(String(event.reason));
  window.entropyReportError('처리되지 않은 Promise 거부', event.reason);
});

// Stop the work and report each failing block once in the debug panel.
function reportVmErrors(handle, sourceMap) {
  const seen = new Set();
  handle.vm.onError = (error) => {
    if (handle.vm.state !== 'stop') handle.stop();
    const key = error.blockId + ':' + error.message;
    if (seen.has(key)) return;
    seen.add(key);
    const at = error.blockId && sourceMap[error.blockId];
    const where = at
      ? (at.file ? at.file + ':' : '') + at.line + ':' + at.column
      : error.blockId
        ? '블록 ' + error.blockId
        : '위치를 알 수 없음';
    const reported = new Error(formatVmError(error) + ' (' + where + ')');
    if (error.stack) reported.stack = error.stack;
    window.entropyReportError('실행 오류', reported);
    if (error.blockId) window.entropyHighlightBlock(error.blockId);
  };
}

try {
  // Fetch once and share the project between the runner and debug panel.
  const project = await (await fetch('/project.json')).json();
  const sourceMap = await fetch('/sourcemap.json').then((r) => r.json()).catch(() => ({}));
  window.entropySourceMap = sourceMap;
  window.entropyRenderProjectDebug(project);

  const runButtonEarly = document.getElementById('run');
  const cover = document.getElementById('entropy-cover');
  const coverStart = document.getElementById('entropy-start');
  runButtonEarly.disabled = true;
  const stageHost = document.getElementById('stage');
  const handle = await boot({
    project,
    container: stageHost,
    quality: config.quality,
    fps: config.fps ?? undefined,
    showStats: config.showStats,
    autoStart: config.autoStart,
    boost: config.boost,
    svg: config.svg,
    stageWidth: config.stageWidth,
    stageHeight: config.stageHeight,
    kernel: config.kernel,
    // ?stt=<url> tries a local speech recognition server while developing.
    speechServer: () => new URLSearchParams(location.search).get('stt') ?? '',
    // Load local assets behind the start button instead of blocking player construction.
    waitForAssets: false,
  });
  window.entropyRuntime = makeVmRuntime(handle);
  window.entropyPatchEnvironmentBlocks();
  window.entropyLayoutCanvas();
  reportVmErrors(handle, sourceMap);
  const inspector = mountInspector(stageHost, handle, {
    dock: () => document.getElementById('inspector-dock'),
    details: entity => {
      if (entity && window.entropySelectObjectById) {
        const instance = entity.isClone ? entity.target.clones.indexOf(entity) + 1 : 0;
        window.entropySelectObjectById(entity.target.id, instance);
      } else window.entropyOpenDetailedDebug();
    },
  });
  const inspectorToggle = document.getElementById('inspector-toggle');
  inspectorToggle.disabled = false;
  inspectorToggle.onclick = () => inspector.toggle();
  window.addEventListener('pagehide', event => { if (!event.persisted) inspector.dispose(); });
  stageHost.addEventListener('contextmenu', (event) => {
    if (event.target.closest?.('input, textarea, select, button, .entropy-diagnostics')) return;
    event.preventDefault();
    handle.inspect();
  });
  const runButton = runButtonEarly;
  runButton.disabled = false;
  // Files load behind the start button because waitForAssets is disabled on this page.
  coverStart.disabled = false;
  coverStart.onclick = () => {
    handle.start();
    showRunState();
  };
  const RUN_LABEL = { stop: '시작', run: '일시정지', pause: '이어서 하기', stopping: '정지 중' };
  const showRunState = () => {
    const state = handle.vm.state;
    runButton.textContent = RUN_LABEL[state] || RUN_LABEL.stop;
    runButton.classList.toggle('primary', state !== 'run');
    cover.hidden = state !== 'stop';
  };
  runButton.onclick = () => {
    if (handle.vm.state === 'run') handle.pause(); else handle.start();
    showRunState();
  };
  document.getElementById('stop').onclick = () => {
    handle.stop();
    showRunState();
  };
  // Read the button state from the VM because the work can stop itself.
  setInterval(showRunState, 100);
  showRunState();

  const quality = document.getElementById('quality');
  quality.value = String(config.quality);
  quality.onchange = () => {
    handle.renderer.setQuality(Number(quality.value));
    handle.relayout();
  };

  const widthField = document.getElementById('stage-w');
  const heightField = document.getElementById('stage-h');
  const showStage = () => {
    widthField.value = String(handle.stage.width);
    heightField.value = String(handle.stage.height);
  };
  showStage();
  document.getElementById('stage-apply').onclick = () => {
    handle.setStageSize(Number(widthField.value), Number(heightField.value));
    showStage();
  };
  document.getElementById('stage-reset').onclick = () => {
    handle.setStageSize(480, 270);
    showStage();
  };

  if (handle.vm.unknownBlocks.size) {
    console.warn('[entropy] 아직 지원하지 않는 블록:', [...handle.vm.unknownBlocks.keys()].join(', '));
  }
} catch (error) {
  showError(error && error.stack ? error.stack : String(error));
}
${options.reload ? RELOAD_SCRIPT : ''}
</script>
</body>
</html>`;
}

const RELOAD_SCRIPT = `
new EventSource('/__reload').onmessage = () => location.reload();
`;

// Escape script terminators because HTML escaping cannot protect a JavaScript literal.
function jsValue(value: unknown): string {
  return JSON.stringify(value ?? null)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}
