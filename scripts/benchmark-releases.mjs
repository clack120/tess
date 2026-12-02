// Compare the released userscripts on the same locally captured Entry work.
// JSONL records are appended after each completed (or failed) run.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { loadProject } from '@entropy/vm';
import { assetRoutes, withServedAssets } from '@entropy/player';
import { chromium } from 'playwright-core';
import { summarizeCpuProfile } from './cpu-profile.ts';
import { parseBenchmarkBoost, benchmarkBoostConfigMatches, benchmarkBoostFailures, benchmarkBoostComplete } from './benchmark-boost.ts';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); if (i < 0) return fallback; const value = args[i + 1]; if (!value || value.startsWith('--')) throw new Error(`Missing ${name}`); return value; };
const oldFile = opt('--old', ''), newFile = opt('--new', ''), projectFile = opt('--project', '');
const out = opt('--out', ''), screenDir = opt('--screens', '');
const runs = Number(opt('--runs', '3')), warmup = Number(opt('--warmup', '3')), seconds = Number(opt('--seconds', '5'));
const checkpointFrames = Number(opt('--checkpoint-frames', '0'));
const profile = args.includes('--profile');
const boostMode = parseBenchmarkBoost(opt('--boost', 'default'));
const executablePath = opt('--chromium', process.env.CHROMIUM_PATH || undefined);
const targetScene = opt('--scene', '');
if (!oldFile || !newFile || !projectFile || !out || !screenDir || !Number.isInteger(runs) || runs < 1 || !Number.isFinite(warmup) || warmup < 0 || !Number.isFinite(seconds) || seconds <= 0 || !Number.isInteger(checkpointFrames) || checkpointFrames < 0) throw Error('Usage: bun scripts/benchmark-releases.mjs --old old.user.js --new new.user.js --project work.ent --out private.jsonl --screens private-dir [--boost default|on|off]');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const oldCode = fs.readFileSync(oldFile, 'utf8'), newCode = fs.readFileSync(newFile, 'utf8');
// Hash large project files incrementally instead of allocating another full copy.
const projectDigest = createHash('sha256');
for await (const chunk of fs.createReadStream(projectFile)) projectDigest.update(chunk);
// The fixed fonts must also match when resuming an interrupted comparison.
const offline = fs.readFileSync('build/entropy-offline.html', 'utf8');
const first = offline.indexOf('<style>\n'), last = offline.indexOf('\nhtml,body,#stage', first);
if (first < 0 || last < 0) throw Error('Build offline HTML first to supply fixed fonts');
const fonts = offline.slice(first + '<style>\n'.length, last);
const config = { harnessVersion: 2, checkpointFrames, profile, boostMode, projectHash: projectDigest.digest('hex'), oldHash: digest(oldCode), newHash: digest(newCode), fontsHash: digest(fonts), warmup, seconds, targetSceneHash: targetScene ? digest(targetScene) : '' };
fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
fs.mkdirSync(screenDir, { recursive: true, mode: 0o700 });
if ((fs.statSync(screenDir).mode & 0o077) !== 0) throw Error('Screenshot directory must be private');
if (fs.existsSync(out) && (fs.statSync(out).mode & 0o077) !== 0) throw Error('Output file must be private');
let raw = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
if (raw && !raw.endsWith('\n')) {
  const boundary = raw.lastIndexOf('\n') + 1;
  fs.writeFileSync(`${out}.partial-${Date.now()}`, raw.slice(boundary), { mode: 0o600, flag: 'wx' });
  fs.truncateSync(out, Buffer.byteLength(raw.slice(0, boundary)));
  raw = raw.slice(0, boundary);
}
const saved = raw.split('\n').filter(Boolean).map(line => JSON.parse(line));
if (saved.some(row => !benchmarkBoostConfigMatches(row, boostMode) || Object.entries(config).some(([key, value]) => key !== 'boostMode' && (key === 'profile' ? (row[key] ?? false) : row[key]) !== value))) throw Error('Output has different input or timing settings');
// Older rows do not prove the boost state. Preserve them but repeat those runs.
const completed = new Set(saved.filter(benchmarkBoostComplete).map(row => `${row.variant}:${row.run}`));
const save = row => { fs.appendFileSync(out, JSON.stringify(row) + '\n', { mode: 0o600 }); saved.push(row); console.log(JSON.stringify(row)); };
const loaded = await loadProject(projectFile);
const routes = assetRoutes(loaded.assets, loaded.assetDirs);
const project = withServedAssets(loaded.project, routes.rewrites);
const assets = new Map(routes.files);
for (const { source, target } of loaded.assets) if (target.startsWith('temp/')) assets.set('/uploads/' + target.slice(5), source);
// Keep fonts identical and local for both scripts; do not download project data.
const html = `<!doctype html><meta charset="utf-8"><meta name="csrf-token" content=""><style>${fonts}\nhtml,body{margin:0}#host{position:relative;width:1280px;height:720px}iframe{border:0;width:100%;height:100%}</style><div id="host"><iframe src="/iframe/benchmark"></iframe></div>`;
const contentType = file => ({ svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', json: 'application/json' }[path.extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream');
let browser, failed = false;
try {
  browser = await chromium.launch({ headless: true, executablePath, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const version = browser.version();
  if (saved.some(row => row.browserVersion && row.browserVersion !== version)) throw Error('Output belongs to another browser version');
  const browserCdp = await browser.newBrowserCDPSession();
  for (let run = 1; run <= runs; run++) for (const [variant, code] of (run % 2 ? [['old', oldCode], ['new', newCode]] : [['new', newCode], ['old', oldCode]])) {
    if (completed.has(`${variant}:${run}`)) { console.log(`resume ${variant} ${run}`); continue; }
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
    // Playwright does not specify the ordering between separate init scripts.
    const seed = `(()=>{let state=1;Math.random=()=>((state=Math.imul(state,1664525)+1013904223>>>0)/4294967296);try{localStorage.setItem('entropy-userscript-asset-cache','0')}catch{}})();\n`;
    await context.addInitScript({ content: seed + code });
    let missing = 0, blocked = 0, pageErrors = 0, phase = 'navigate';
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://playentry.org') { blocked++; return route.abort(); }
      if (url.pathname === '/iframe/benchmark') return route.fulfill({ status: 204, body: '' });
      if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204, body: '' });
      if (url.pathname === '/project/benchmark') return route.fulfill({ status: 200, contentType: 'text/html', body: html });
      if (url.pathname === '/graphql/SELECT_PROJECT') return route.fulfill({ status: 200, json: { data: { project: { ...project, id: 'benchmark', name: 'benchmark', thumb: null } } } });
      if (url.pathname === '/graphql/GET_CLOUD_SERVER_INFO') return route.fulfill({ status: 200, json: { data: { cloudServerInfo: null } } });
      const local = assets.get(decodeURIComponent(url.pathname));
      if (local && fs.existsSync(local)) return route.fulfill({ status: 200, contentType: contentType(local), body: fs.readFileSync(local) });
      missing++; return route.fulfill({ status: 404, body: '' });
    });
    const page = await context.newPage(); page.on('pageerror', () => pageErrors++);
    try {
      const began = performance.now();
      await page.goto('https://playentry.org/project/benchmark', { waitUntil: 'domcontentloaded', timeout: 60000 });
      phase = 'load';
      await page.locator('.entropy-start:visible').waitFor({ timeout: 120000 });
      phase = 'boost_setting';
      const boostInput = page.locator('.entropy-boost input');
      if (await boostInput.count() !== 1) throw Error('Boost control unavailable');
      const desired = boostMode === 'default' ? null : boostMode === 'on';
      if (desired !== null && await boostInput.isChecked() !== desired) await page.locator('.entropy-boost-text').click({ timeout: 10000 });
      const checked = await boostInput.isChecked();
      const actual = await page.evaluate(() => window.entropy?.vm?.boost);
      if (typeof actual !== 'boolean' || checked !== actual || (desired !== null && actual !== desired)) throw Error('Boost setting did not take effect');
      phase = 'fonts';
      await page.evaluate(() => document.fonts.ready);
      const readyMs = performance.now() - began;
      const attempt = randomUUID();
      phase = 'idle_screenshot';
      const idleScreenshot = await page.locator('.entropy-player canvas').first().screenshot();
      const idleFile = `${variant}-${run}-${attempt}-idle.png`;
      fs.writeFileSync(path.join(screenDir, idleFile), idleScreenshot, { mode: 0o600, flag: 'wx' });
      if (checkpointFrames) await page.evaluate(target => {
        const vm = entropy.vm, original = vm.tick;
        if (typeof original !== 'function') throw Error('VM ticks unavailable');
        vm.tick = function (...args) {
          const result = original.apply(this, args);
          if (this.frame >= target) { this.tick = original; this.pause(false); }
          return result;
        };
      }, checkpointFrames);
      phase = 'start';
      await page.locator('.entropy-start:visible').click({ timeout: 30000 });
      let checkpointFile, checkpointHash, checkpointStateHash, checkpointSceneHash, checkpointClock;
      if (checkpointFrames) {
        phase = 'checkpoint';
        await page.waitForFunction(target => entropy.vm.state === 'pause' && entropy.vm.frame === target, checkpointFrames, { timeout: 60000 });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const bytes = await page.locator('.entropy-player canvas').first().screenshot();
        checkpointFile = `${variant}-${run}-${attempt}-checkpoint.png`;
        fs.writeFileSync(path.join(screenDir, checkpointFile), bytes, { mode: 0o600, flag: 'wx' });
        checkpointHash = digest(bytes);
        const checkpoint = await page.evaluate(() => {
          const vm = entropy.vm;
          return { scene: vm.currentSceneId, clock: vm.clock, variables: vm.variables.map(v => [v.id, v.value, v.array]), clones: vm.targets.map(t => [t.id, t.clones.length]) };
        });
        checkpointClock = checkpoint.clock;
        checkpointSceneHash = typeof checkpoint.scene === 'string' ? digest(checkpoint.scene) : null;
        checkpointStateHash = digest(JSON.stringify([checkpoint.variables, checkpoint.clones]));
        await page.evaluate(() => entropy.vm.start());
      }
      phase = 'run';
      await page.waitForFunction(() => window.entropy?.vm?.state === 'run', null, { timeout: 60000 });
      phase = 'target_scene';
      if (targetScene) await page.waitForFunction(name => entropy.vm.scenes.find(scene => scene.id === entropy.vm.currentSceneId)?.name === name, targetScene, { timeout: 60000 });
      phase = 'warmup';
      await page.waitForTimeout(warmup * 1000);
      phase = 'sample';
      const cdp = await page.context().newCDPSession(page); await cdp.send('Performance.enable');
      if (profile) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.start'); }
      const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]));
      const before = await metrics(), procBefore = (await browserCdp.send('SystemInfo.getProcessInfo')).processInfo;
      const sample = await page.evaluate(async seconds => {
        const vm = entropy.vm, scene = vm.currentSceneId, frame = vm.frame, boostOn = vm.boost;
        const start = performance.now(), intervals = []; let last, changed = false, boostChanged = false;
        await new Promise(resolve => { let handle; const done = () => { cancelAnimationFrame(handle); clearTimeout(timer); resolve(); }; const timer = setTimeout(done, seconds * 1000 + 1000); function tick(now) { if (vm.currentSceneId !== scene) changed = true; if (vm.boost !== boostOn) boostChanged = true; if (last !== undefined) intervals.push(now-last); last = now; if (now - start >= seconds * 1000) done(); else handle = requestAnimationFrame(tick); } handle = requestAnimationFrame(tick); });
        intervals.sort((a,b)=>a-b); const canvas = document.querySelector('.entropy-player canvas'); const rect = canvas?.getBoundingClientRect();
        const unknown = vm.unknownBlocks; const errors = vm.errors;
        return { elapsedMs: performance.now()-start, frames: vm.frame-frame, rafFrames: intervals.length, medianFrameMs: intervals[Math.floor(intervals.length*.5)] ?? null, p95FrameMs: intervals[Math.floor(intervals.length*.95)] ?? null, sceneChanged: changed || vm.currentSceneId !== scene, sceneId: vm.currentSceneId, state: vm.state, boostOn, boostChanged: boostChanged || vm.boost !== boostOn, unknownCount: unknown instanceof Map ? unknown.size : null, vmErrors: Array.isArray(errors) ? errors.length : null, display: canvas ? { pixelWidth: canvas.width, pixelHeight: canvas.height, cssWidth: rect.width, cssHeight: rect.height, dpr: devicePixelRatio } : null };
      }, seconds);
      const after = await metrics(), procAfter = (await browserCdp.send('SystemInfo.getProcessInfo')).processInfo;
      const cpuProfile = profile ? summarizeCpuProfile((await cdp.send('Profiler.stop')).profile) : undefined;
      const prev = new Map(procBefore.map(p => [p.id, p])); const processCpuSeconds = {};
      for (const p of procAfter) { const old = prev.get(p.id); if (old?.type === p.type) processCpuSeconds[p.type] = (processCpuSeconds[p.type] ?? 0) + Math.max(0,p.cpuTime-old.cpuTime); }
      const screenshot = await page.locator('.entropy-player canvas').first().screenshot();
      const screenshotFile = `${variant}-${run}-${attempt}-end.png`; fs.writeFileSync(path.join(screenDir, screenshotFile), screenshot, { mode: 0o600, flag: 'wx' });
      const sceneHash = typeof sample.sceneId === 'string' ? digest(sample.sceneId) : null; delete sample.sceneId;
      const reasons = []; if (sample.state !== 'run' || sample.sceneChanged || !sceneHash) reasons.push('scene_or_state'); if (sample.rafFrames < 5 || !sample.frames) reasons.push('insufficient_samples'); if (pageErrors || (sample.vmErrors ?? 0) > 0) reasons.push('errors'); if (missing || blocked) reasons.push('resource_failure'); if (sample.unknownCount === null) reasons.push('unknown_support'); else if (sample.unknownCount > 0) reasons.push('unsupported_blocks');
      const peer = saved.findLast(row => row.run === run && row.variant !== variant && benchmarkBoostComplete(row) && row.sceneHash && row.display && row.idleScreenshotHash);
      reasons.push(...benchmarkBoostFailures(boostMode, sample.boostOn, sample.boostChanged, peer));
      if (sample.boostOn !== actual) reasons.push('boost_before_sample_changed');
      if (peer && peer.sceneHash !== sceneHash) reasons.push('engine_scene_mismatch');
      if (peer && JSON.stringify(peer.display) !== JSON.stringify(sample.display)) reasons.push('display_mismatch');
      if (peer && peer.idleScreenshotHash !== digest(idleScreenshot)) reasons.push('idle_screen_diff');
      if (peer && checkpointFrames && (!checkpointSceneHash || peer.checkpointSceneHash !== checkpointSceneHash)) reasons.push('checkpoint_scene_mismatch');
      if (peer && checkpointFrames && peer.checkpointStateHash !== checkpointStateHash) reasons.push('checkpoint_state_diff');
      if (peer && checkpointFrames && peer.checkpointHash !== checkpointHash) reasons.push('checkpoint_screen_diff');
      const qualityStatus = !peer ? 'pending_pair' : !checkpointFrames ? 'not_checked'
        : reasons.some(reason => reason.startsWith('checkpoint_') || reason === 'idle_screen_diff' || reason === 'display_mismatch' || reason === 'engine_scene_mismatch' || reason === 'boost_peer_mismatch') ? 'mismatch'
        : (reasons.length || !peer.ok) ? 'unverified' : 'checkpoint_match';
      const cdpSeconds = Object.fromEntries(['TaskDuration','ScriptDuration','LayoutDuration','RecalcStyleDuration'].map(k => [k, (after[k] ?? 0) - (before[k] ?? 0)]));
      const row = { ...config, browserVersion: version, variant, run, ok: !reasons.length, reasons, readyMs, sceneHash, ...sample, cdpSeconds, processCpuSeconds, cpuProfile, missing, blocked, pageErrors, idleScreenshotFile: idleFile, idleScreenshotHash: digest(idleScreenshot), checkpointFile, checkpointHash, checkpointStateHash, checkpointSceneHash, checkpointClock, qualityStatus, endScreenDiff: peer ? peer.screenshotHash !== digest(screenshot) : null, screenshotFile, screenshotHash: digest(screenshot) };
      if (!row.ok) failed = true; save(row);
    } catch (error) { failed = true; save({ ...config, browserVersion: version, variant, run, ok: false, phase, errorType: ['TimeoutError','TypeError','AbortError'].includes(error?.name) ? error.name : 'Error', missing, blocked, pageErrors }); }
    finally { await context.close(); }
  }
} finally { await browser?.close(); loaded.cleanup(); }
if (failed) process.exitCode = 1;
