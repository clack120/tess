// Compare the same .ent in EntryJS and Tess in Chromium. Each completed run is appended as JSONL.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { loadProject, serveVm } from '@entropy/vm';
import { serveProject } from '@entropy/player';
import { chromium } from 'playwright-core';
import { benchmarkCompleted, benchmarkFailures, benchmarkSceneConflict } from './benchmark-result.ts';
import { parseStageClick } from './benchmark-input.ts';

const args = process.argv.slice(2);
const option = (key, fallback) => {
  const index = args.indexOf(key);
  if (index < 0) return fallback;
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`Missing value for ${key}`);
  return value;
};
const file = option('--project', '');
const output = option('--out', '.handoff/entry-vm-benchmark.jsonl');
const runs = Number(option('--runs', '3'));
const seconds = Number(option('--seconds', '5'));
const warmup = Number(option('--warmup', '3'));
const targetScene = option('--scene', '');
const clickScene = option('--click-scene', '');
const click = parseStageClick(option('--click', undefined));
const clickDelay = Number(option('--click-delay', '0'));
const profile = args.includes('--profile');
const noRender = args.includes('--no-render');
const noDraw = args.includes('--no-draw');
const instrumentRender = args.includes('--instrument-render');
const gpuPasses = args.includes('--gpu-passes');
const noMsaa = args.includes('--diagnostic-no-msaa');
const hardware = args.includes('--hardware');
const headed = args.includes('--headed');
const screenshots = args.includes('--screens');
const engineFilter = option('--engine', 'both');
const executablePath = option('--chromium', process.env.CHROMIUM_PATH || undefined);
if (!file || !Number.isInteger(runs) || runs < 1 || !Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(warmup) || warmup < 0 || !['both', 'entry', 'tess'].includes(engineFilter) || !Number.isFinite(clickDelay) || clickDelay < 0 || (!click && (clickDelay !== 0 || clickScene)) || ((noRender || noDraw || instrumentRender || noMsaa) && engineFilter !== 'tess') || (noRender && noDraw) || (gpuPasses && !instrumentRender)) {
  throw new Error('Usage: bun scripts/benchmark-entry-vm.mjs --project work.ent [--out results.jsonl] [--runs 3] [--seconds 5] [--warmup 3] [--chromium /path/to/chrome] [--click x,y --click-scene name --click-delay seconds]');
}
const hash = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const targetSceneHash = targetScene ? createHash('sha256').update(targetScene).digest('hex') : '';
const clickSceneHash = clickScene ? createHash('sha256').update(clickScene).digest('hex') : '';
const errorType = error => ['Error', 'TypeError', 'RangeError', 'TimeoutError', 'AbortError'].includes(error?.name) ? error.name : 'Error';
fs.mkdirSync(path.dirname(output), { recursive: true });
let saved = fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '';
if (saved && !saved.endsWith('\n')) {
  const end = saved.lastIndexOf('\n') + 1;
  const partial = `${output}.partial-${Date.now()}`;
  fs.writeFileSync(partial, saved.slice(end), { mode: 0o600, flag: 'wx' });
  fs.truncateSync(output, Buffer.byteLength(saved.slice(0, end)));
  saved = saved.slice(0, end);
  console.warn(`Incomplete final record preserved in ${partial}`);
}
const existing = saved.split('\n').filter(Boolean).map(line => JSON.parse(line));
if (existing.some(row => row.sha256 !== hash || row.seconds !== seconds || row.warmup !== warmup || (row.targetSceneHash ?? '') !== targetSceneHash || (row.clickSceneHash ?? '') !== clickSceneHash || JSON.stringify(row.click ?? null) !== JSON.stringify(click) || (row.clickDelay ?? 0) !== clickDelay || !!row.profiled !== profile || !!row.noRender !== noRender || !!row.noDraw !== noDraw || !!row.instrumentRender !== instrumentRender || !!row.gpuPasses !== gpuPasses || !!row.noMsaa !== noMsaa || !!row.hardware !== hardware || !!row.headed !== headed || !!row.screenshots !== screenshots)) throw new Error('Output belongs to a different project or timing configuration; choose another --out.');
const screenDir = `${output}.screens`;
if (screenshots) fs.mkdirSync(screenDir, { recursive: true, mode: 0o700 });
const completed = new Set(existing.filter(row => benchmarkCompleted(row) && (!screenshots ||
  (typeof row.screenshotFile === 'string' && row.screenshotFile === path.basename(row.screenshotFile) && fs.existsSync(path.join(screenDir, row.screenshotFile))))).map(row => `${row.engine}:${row.run}`));
const log = row => { fs.appendFileSync(output, JSON.stringify(row) + '\n', { mode: 0o600 }); existing.push(row); console.log(JSON.stringify(row)); };
const loaded = await loadProject(file);
const opts = { project: loaded.project, assets: loaded.assets, assetDirs: loaded.assetDirs, name: loaded.name, port: 0, boost: false };
const servers = [];
let browser;
let failed = false;
try {
  servers.push(await serveProject(opts));
  servers.push(await serveVm(opts));
  const graphicsArgs = hardware ? ['--use-gl=angle', '--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-software-rasterizer']
    : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
  browser = await chromium.launch({ headless: !headed, executablePath, args: ['--no-sandbox', ...graphicsArgs] });
  const browserVersion = browser.version();
  const browserCdp = await browser.newBrowserCDPSession();
  if (existing.some(row => row.browserVersion && row.browserVersion !== browserVersion)) throw new Error('Output belongs to a different browser version; choose another --out.');
  for (let run = 1; run <= runs; run++) for (const [engine, server] of [['entry', servers[0]], ['tess', servers[1]]]) {
    if (engineFilter !== 'both' && engine !== engineFilter) continue;
    if (completed.has(`${engine}:${run}`)) { console.log(`resume: ${engine} ${run} already saved`); continue; }
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    if (noMsaa) await page.route('**/vm/render/renderer.ts', async route => {
      const response = await route.fetch();
      const source = await response.text();
      const needle = 'antialias: options.antialias ?? true,';
      if (!source.includes(needle)) throw new Error('renderer diagnostic patch unavailable');
      await route.fulfill({ response, body: source.replace(needle, 'antialias: false,') });
    });
    const errors = [];
    // Messages can contain request URLs or user data; retain only error types.
    page.on('pageerror', error => errors.push(errorType(error)));
    let phase = 'navigation';
    try {
      const startupAt = performance.now();
      await page.goto(server.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      phase = 'initialize';
      await page.waitForFunction(engine => engine === 'entry' ? !!window.Entry?.engine && !!window.Entry?.container : !!window.entropy?.vm, engine, { timeout: 60000 });
      if (engine === 'entry') {
        const gate = page.locator('#start-gate');
        if (await gate.isVisible()) await gate.click(); else await page.evaluate(() => Entry.engine.toggleRun());
      } else await page.evaluate(() => entropy.start());
      if (noRender) await page.evaluate(() => { entropy.vm.renderer.flush = () => {}; });
      if (noDraw) await page.evaluate(() => { entropy.vm.renderer.draw = () => {}; });
      if (click) {
        phase = 'click_scene';
        if (clickScene) await page.waitForFunction(({ engine, scene }) => engine === 'entry'
          ? Entry.scene.selectedScene?.name === scene
          : entropy.vm.scenes.find(item => item.id === entropy.vm.currentSceneId)?.name === scene,
        { engine, scene: clickScene }, { timeout: 60000 });
        phase = 'click';
        if (clickDelay) await page.waitForTimeout(clickDelay * 1000);
        const stage = page.locator('canvas').filter({ visible: true }).first();
        await stage.waitFor({ state: 'visible', timeout: 60000 });
        const bounds = await stage.boundingBox();
        if (!bounds || bounds.width <= 0 || bounds.height <= 0) throw new Error('Stage is not visible');
        await page.mouse.click(bounds.x + bounds.width * click[0], bounds.y + bounds.height * click[1]);
      }
      phase = 'target_scene';
      if (targetScene) await page.waitForFunction(({ engine, targetScene }) => engine === 'entry'
        ? Entry.scene.selectedScene?.name === targetScene
        : entropy.vm.scenes.find(scene => scene.id === entropy.vm.currentSceneId)?.name === targetScene,
      { engine, targetScene }, { timeout: 60000 });
      const startupMs = performance.now() - startupAt;
      phase = 'measurement';
      await page.waitForTimeout(warmup * 1000);
      if (instrumentRender) await page.evaluate(({ gpuPasses }) => {
        const renderer = entropy.vm.renderer;
        window.__benchRendererStats = {};
        window.__benchTouches = {};
        const previous = new WeakMap();
        const entityPrototype = Object.getPrototypeOf(entropy.vm.targets[0].entity);
        const originalTouch = entityPrototype.touch;
        entityPrototype.touch = function () {
          const rawCaller = new Error().stack?.split('\n')[2] ?? '';
          const matched = /\b(?:Entity|Object)\.(setX|setY|setVisible|setRegX|setRegY|setImage|applyEffects|textColor|textBgColor)\b/.exec(rawCaller);
          const caller = matched?.[1] ?? '(other)';
          const state = JSON.stringify([this.x, this.y, this.rotation, this.scaleX, this.scaleY, this.regX, this.regY,
            this.width, this.height, this.visible, this.picture?.id, this.effect, this.text, this.colour, this.bgColor,
            this.fontSize, this.fontFamily, this.fontBold, this.fontItalic, this.underLine, this.strike, this.textAlign, this.lineBreak]);
          const unchanged = previous.get(this) === state;
          previous.set(this, state);
          const key = `[${this.visible && this.target.sceneId === entropy.vm.currentSceneId ? 'visible' : 'hidden'}, ${unchanged ? 'same' : 'changed'}]: ${caller}`;
          window.__benchTouches[key] = (window.__benchTouches[key] ?? 0) + 1;
          return originalTouch.apply(this, arguments);
        };
        for (const name of ['flush', 'draw', 'sync', 'syncTextBox', 'redrawPen']) {
          const original = renderer[name];
          if (typeof original !== 'function') continue;
          const stat = window.__benchRendererStats[name] = { calls: 0, ms: 0, maxMs: 0 };
          renderer[name] = function (...args) { const start = performance.now(); try { return original.apply(this, args); } finally { const elapsed = performance.now() - start; stat.calls++; stat.ms += elapsed; stat.maxMs = Math.max(stat.maxMs, elapsed); } };
        }
        const gl = renderer.app.renderer.gl;
        window.__benchGlStats = {};
        if (gl) for (const name of ['bindFramebuffer', 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
          const original = gl[name];
          if (typeof original !== 'function') continue;
          window.__benchGlStats[name] = 0;
          gl[name] = function (...args) { window.__benchGlStats[name]++; return original.apply(this, args); };
        }
        const timer = gl?.getExtension('EXT_disjoint_timer_query_webgl2');
        window.__benchGpuTimer = { supported: !!timer, completed: 0, totalMs: 0, maxMs: 0, discarded: 0, pending: 0 };
        if (timer && !gpuPasses) {
          const original = renderer.draw;
          const queue = [];
          renderer.draw = function (...args) {
            const stats = window.__benchGpuTimer;
            const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);
            while (queue.length && (disjoint || gl.getQueryParameter(queue[0], gl.QUERY_RESULT_AVAILABLE))) {
              const query = queue.shift();
              if (disjoint) stats.discarded++;
              else {
                const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
                stats.completed++; stats.totalMs += ms; stats.maxMs = Math.max(stats.maxMs, ms);
              }
              gl.deleteQuery(query);
            }
            const query = queue.length < 256 ? gl.createQuery() : null;
            if (query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
            try { return original.apply(this, args); }
            finally { if (query) { gl.endQuery(timer.TIME_ELAPSED_EXT); queue.push(query); } stats.pending = queue.length; }
          };
        }
        window.__benchGpuPasses = { supported: !!timer, completed: {}, discarded: 0, pending: 0 };
        if (timer && gpuPasses) {
          const original = gl.drawElements;
          const queue = [];
          gl.drawElements = function (mode, count, type, offset) {
            const stats = window.__benchGpuPasses;
            const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);
            while (queue.length && (disjoint || gl.getQueryParameter(queue[0].query, gl.QUERY_RESULT_AVAILABLE))) {
              const { query, key } = queue.shift();
              if (disjoint) stats.discarded++;
              else {
                const result = stats.completed[key] ??= { calls: 0, totalMs: 0, maxMs: 0 };
                const ms = gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
                result.calls++; result.totalMs += ms; result.maxMs = Math.max(result.maxMs, ms);
              }
              gl.deleteQuery(query);
            }
            const query = queue.length < 256 ? gl.createQuery() : null;
            if (query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
            try { return original.call(this, mode, count, type, offset); }
            finally { if (query) { gl.endQuery(timer.TIME_ELAPSED_EXT); queue.push({ query, key: `${mode}:${count}:${type}` }); } stats.pending = queue.length; }
          };
        }
        const filter = renderer.app.renderer.filter;
        window.__benchFilterStats = {};
        if (filter) for (const name of ['push', 'pop', 'applyFilter']) {
          const original = filter[name];
          if (typeof original !== 'function') continue;
          window.__benchFilterStats[name] = 0;
          filter[name] = function (...args) { window.__benchFilterStats[name]++; return original.apply(this, args); };
        }
      }, { gpuPasses });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Performance.enable');
      if (profile) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.start'); }
      const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(item => [item.name, item.value]));
      const before = await metrics();
      const processBefore = (await browserCdp.send('SystemInfo.getProcessInfo')).processInfo;
      const samplePromise = page.evaluate(async ({ seconds, engine }) => {
        const beforeFrame = engine === 'tess' ? entropy.vm.frame : null;
        const currentScene = () => engine === 'tess' ? entropy.vm.currentSceneId : Entry.scene.selectedScene?.id;
        const initialScene = currentScene();
        let sceneChanged = false;
        const intervals = []; let previous; const start = performance.now();
        await new Promise(resolve => {
          let request = 0;
          const finish = () => { cancelAnimationFrame(request); clearTimeout(timer); resolve(); };
          // Finish even when the browser stops scheduling animation frames.
          const timer = setTimeout(finish, seconds * 1000 + 1000);
          function frame(now) { if (currentScene() !== initialScene) sceneChanged = true; if (previous !== undefined) intervals.push(now - previous); previous = now; if (now - start >= seconds * 1000) finish(); else request = requestAnimationFrame(frame); }
          request = requestAnimationFrame(frame);
        });
        const elapsed = performance.now() - start;
        const state = engine === 'tess' ? { state: entropy.vm.state, sceneName: entropy.vm.scenes.find(scene => scene.id === entropy.vm.currentSceneId)?.name, sceneId: entropy.vm.currentSceneId, frames: entropy.vm.frame - beforeFrame, errorCount: entropy.vm.errors.length, unknownCount: entropy.vm.unknownBlocks.size } : { state: Entry.engine.state, sceneName: Entry.scene.selectedScene?.name, sceneId: Entry.scene.selectedScene?.id };
        const canvas = [...document.querySelectorAll('canvas')].find(element => { const rect = element.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; });
        const rect = canvas?.getBoundingClientRect();
        const gl = engine === 'tess' ? entropy.vm.renderer.app.renderer.gl : document.createElement('canvas').getContext('webgl2');
        const info = gl?.getExtension('WEBGL_debug_renderer_info');
        const gpu = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : null;
        const display = canvas ? { pixelWidth: canvas.width, pixelHeight: canvas.height, cssWidth: rect.width, cssHeight: rect.height,
          devicePixelRatio: window.devicePixelRatio,
          backend: engine === 'entry' ? (canvas.getContext('2d') ? 'canvas2d' : 'other') : (entropy.vm.renderer.app.renderer.gl ? 'webgl' : 'other'), gpu } : null;
        if (engine === 'entry') gl?.getExtension('WEBGL_lose_context')?.loseContext();
        intervals.sort((a, b) => a - b);
        return { elapsedMs: elapsed, sceneCheckedDuringSample: true, sceneChanged: sceneChanged || currentScene() !== initialScene, rafFrames: intervals.length, medianFrameMs: intervals[Math.floor(intervals.length * .5)] ?? null, p95FrameMs: intervals[Math.floor(intervals.length * .95)] ?? null, state, display };
      }, { seconds, engine });
      let sampleTimer;
      const sample = await Promise.race([
        samplePromise,
        new Promise((_, reject) => { sampleTimer = setTimeout(() => reject(new Error('sampling timeout')), seconds * 1000 + 10000); }),
      ]).finally(() => clearTimeout(sampleTimer));
      const after = await metrics();
      const processAfter = (await browserCdp.send('SystemInfo.getProcessInfo')).processInfo;
      const previousProcesses = new Map(processBefore.map(process => [process.id, process]));
      const processCpuSeconds = {};
      for (const process of processAfter) {
        const previous = previousProcesses.get(process.id);
        if (!previous || previous.type !== process.type) continue;
        processCpuSeconds[process.type] = (processCpuSeconds[process.type] ?? 0) + Math.max(0, process.cpuTime - previous.cpuTime);
      }
      const rendererStats = instrumentRender ? await page.evaluate(() => {
        const renderer = entropy.vm.renderer;
        const gl = renderer.app.renderer.gl;
        const debugRenderer = gl?.getExtension('WEBGL_debug_renderer_info');
        const visible = [...renderer.views].filter(([entity, view]) => entity.target.sceneId === entropy.vm.currentSceneId && view.root.visible);
        const filters = visible.map(([entity, view]) => ({ count: view.effectFilters.length,
          brightness: Number(entity.effect.brightness) || 0, hsv: Number(entity.effect.hsv) || 0, hue: Number(entity.effect.hue) || 0 })).filter(item => item.count);
        const objects = visible.map(([entity]) => ({ x: Number(entity.x), y: Number(entity.y), width: Number(entity.width), height: Number(entity.height), scaleX: Number(entity.scaleX), scaleY: Number(entity.scaleY), alpha: Number(entity.effect.alpha) }));
        return { methods: window.__benchRendererStats, gl: window.__benchGlStats, gpuTimer: window.__benchGpuTimer, gpuPasses: window.__benchGpuPasses, filterCalls: window.__benchFilterStats,
          touches: Object.entries(window.__benchTouches).sort((a, b) => b[1] - a[1]).slice(0, 20),
          canvas: { width: renderer.app.canvas.width, height: renderer.app.canvas.height, resolution: renderer.app.renderer.resolution,
            samples: gl?.getParameter(gl.SAMPLES), gpu: debugRenderer ? gl.getParameter(debugRenderer.UNMASKED_RENDERER_WEBGL) : null },
          views: renderer.views.size, visible: visible.length, filtered: filters.length, filters, objects };
      }) : undefined;
      let cpuProfile;
      if (profile) {
        const { profile: data } = await cdp.send('Profiler.stop');
        const nodes = new Map(data.nodes.map(node => [node.id, node.callFrame]));
        const totals = new Map();
        for (let i = 0; i < (data.samples?.length ?? 0); i++) {
          const frame = nodes.get(data.samples[i]);
          if (!frame) continue;
          const origin = frame.url.startsWith('entropy-generated-') ? 'generated' : frame.url.includes('/vm/') ? 'tess' : frame.url.includes('/lib/dist/entry') ? 'entry' : frame.url ? 'external' : 'browser';
          const known = new Set(['getImageData', 'drawImage', 'bindBuffer', 'flush', 'draw', 'sync', 'tick', '(idle)', '(program)', '(garbage collector)']);
          const key = `${known.has(frame.functionName) ? frame.functionName : '(other)'} [${origin}]`;
          totals.set(key, (totals.get(key) ?? 0) + (data.timeDeltas?.[i] ?? 0));
        }
        cpuProfile = [...totals].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([frame, micros]) => ({ frame, ms: micros / 1000 }));
      }
      const delta = Object.fromEntries(['TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'].map(key => [key, (after[key] ?? 0) - (before[key] ?? 0)]));
      let screenshotFile;
      if (screenshots) {
        phase = 'screenshot';
        const canvas = page.locator('canvas').filter({ visible: true }).first();
        const png = await canvas.screenshot({ timeout: 10000 });
        screenshotFile = `${engine}-${run}-${randomUUID()}.png`;
        fs.writeFileSync(path.join(screenDir, screenshotFile), png, { mode: 0o600, flag: 'wx' });
      }
      const sceneName = sample.state.sceneName;
      const sceneId = sample.state.sceneId;
      sample.sceneKnown = typeof sceneId === 'string' && sceneId.length > 0;
      sample.sceneHashVersion = 2;
      sample.observedSceneHash = sample.sceneKnown ? createHash('sha256').update(sceneId).digest('hex') : null;
      const sceneMatches = !targetScene || sceneName === targetScene;
      delete sample.state.sceneName;
      delete sample.state.sceneId;
      const failureReasons = benchmarkFailures({ ...sample, engine }, errors, sceneMatches);
      if (benchmarkSceneConflict(existing, engine, run, sample.observedSceneHash)) failureReasons.push('engine_scene_mismatch');
      if (hardware && (!sample.display?.gpu || /swiftshader|llvmpipe|software/i.test(sample.display.gpu))) failureReasons.push('hardware_gpu_unavailable');
      const row = { ok: failureReasons.length === 0, failureReasons, engine, run, sha256: hash, seconds, warmup, targetSceneHash, clickSceneHash, click, clickDelay, profiled: profile, noRender, noDraw, instrumentRender, gpuPasses, noMsaa, hardware, headed, screenshots, browserVersion, startupMs, ...sample, cdpSeconds: delta, processCpuSeconds, cpuProfile, rendererStats, screenshotFile, pageErrorTypes: errors };
      if (!row.ok) failed = true;
      log(row);
    } catch (error) { failed = true; log({ ok: false, engine, run, sha256: hash, seconds, warmup, targetSceneHash, clickSceneHash, click, clickDelay, profiled: profile, noRender, noDraw, instrumentRender, gpuPasses, noMsaa, hardware, headed, screenshots, browserVersion, failurePhase: phase, errorType: errorType(error), pageErrorTypes: errors }); }
    finally { await page.close(); }
  }
} finally { await browser?.close(); for (const server of servers) await server.close(); loaded.cleanup(); }
if (failed) process.exitCode = 1;
