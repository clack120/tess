import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASK_FIELD_STYLE } from './src/web/ask-style.ts';
import { CHART_WINDOW_STYLE } from './src/web/chart-view.ts';
import { EXTRAS_DIALOG_STYLE } from './src/web/extras.ts';
import { offlineFonts } from './src/node/offline-fonts.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fonts = await offlineFonts(root);
const result = await Bun.build({
  entrypoints: [path.join(root, 'packages/vm/src/offline/main.ts')],
  target: 'browser', format: 'iife', minify: true,
});
if (!result.success) throw new Error(result.logs.map(String).join('\n'));
const js = (await result.outputs[0]!.text()).replaceAll('</script', '<\\/script');
const images = path.join(root, 'node_modules/@entrylabs/entry/images');
const khaiii = path.join(root, 'packages/vm/node_modules/khaiii/dist');
const builtins: Record<string, string> = {};
builtins['tensorflow/tf.min.js'] = fs.readFileSync(path.join(root, 'packages/vm/node_modules/@tensorflow/tfjs/dist/tf.min.js')).toString('base64');
builtins['libsvm/libsvm.js'] = fs.readFileSync(path.join(root, 'packages/vm/node_modules/libsvm-js/dist/browser/asm/libsvm.js')).toString('base64');
for (const file of ['_1x1.png', ...fs.readdirSync(path.join(images, 'media')).map(name => `media/${name}`)]) {
  if (!/\.(?:png|svg|mp3|wav|ogg)$/i.test(file)) continue;
  builtins[`images/${file}`] = fs.readFileSync(path.join(images, file)).toString('base64');
}
for (const name of ['khaiii.js', 'libkhaiii.wasm']) {
  builtins[`khaiii/${name}`] = fs.readFileSync(path.join(khaiii, name)).toString('base64');
}
for (const name of fs.readdirSync(path.join(khaiii, 'resources'))) {
  builtins[`khaiii/resources/${name}`] = fs.readFileSync(path.join(khaiii, 'resources', name)).toString('base64');
}
// Keep license notices with the single-file distribution, including Pixi's dependencies.
const notices: string[] = [];
for (const name of ['LICENSE', 'LICENSE-TESS']) notices.push(`Entropy ${name}\n${fs.readFileSync(path.join(root, name), 'utf8')}`);
const seen = new Set<string>();
function includeNotices(folder: string, dependencies: boolean): void {
  folder = fs.realpathSync(folder);
  if (seen.has(folder)) return;
  seen.add(folder);
  const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')) as { name: string; version: string; dependencies?: Record<string, string> };
  for (const name of fs.readdirSync(folder).filter(name => /^(?:licen[cs]e|notice|copying)(?:\.(?:md|txt))?$/i.test(name))) {
    notices.push(`${pkg.name} ${pkg.version}: ${name}\n${fs.readFileSync(path.join(folder, name), 'utf8')}`);
  }
  if (!dependencies) return;
  for (const name of Object.keys(pkg.dependencies ?? {})) {
    if (name.startsWith('@types/') || name === '@webgpu/types') continue;
    let current = folder;
    for (;;) {
      const candidate = path.join(current, 'node_modules', name);
      if (fs.existsSync(path.join(candidate, 'package.json'))) { includeNotices(candidate, true); break; }
      const parent = path.dirname(current);
      if (parent === current) throw new Error(`${pkg.name} 의 라이선스를 찾을 수 없습니다: ${name}`);
      current = parent;
    }
  }
}
includeNotices(path.join(root, 'packages/vm/node_modules/pixi.js'), true);
includeNotices(path.join(root, 'packages/vm/node_modules/dexie'), true);
includeNotices(path.join(root, 'packages/vm/node_modules/ua-parser-js'), true);
includeNotices(path.join(root, 'packages/vm/node_modules/khaiii'), true);
includeNotices(path.join(root, 'packages/vm/node_modules/libsvm-js'), true);
notices.push(`TensorFlow.js 4.22.0, Apache-2.0\n${fs.readFileSync(path.join(root, 'packages/vm/node_modules/khaiii/LICENSE'), 'utf8')}`);
includeNotices(path.join(root, 'node_modules/@entrylabs/entry'), false);
const licenseText = notices.join('\n\n').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const html = `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; connect-src data: blob:; worker-src blob:; font-src data: blob:">
<title>Entropy 오프라인 실행기</title>
<style>
${fonts}
html,body,#stage,.entropy-stage{height:100%;margin:0}html,body,.entropy-stage{overflow:hidden}.entropy-stage{display:grid;place-items:center}.entropy-stage canvas{display:block}.entropy-frame,#stage{position:relative}
#drop-label,#status,#menu{position:fixed;z-index:100;background:white;margin:0}#drop-label{top:0;left:0}#status{top:2em;left:0}#menu{padding:0;border:1px solid}#menu button{display:block;width:100%}
${ASK_FIELD_STYLE}${CHART_WINDOW_STYLE}${EXTRAS_DIALOG_STYLE}
</style></head><body>
<div id="stage"></div>
<p id="drop-label">.ent 파일을 놓거나 선택하세요. <input id="file" type="file" accept=".ent"></p>
<p id="status" role="status" aria-live="polite" hidden></p>
<menu id="menu" hidden><button id="stop">정지</button><button id="start">실행</button><button id="pause">일시정지</button><button id="debug">디버그</button></menu>
<template id="licenses">${licenseText}</template>
<script>const OFFLINE_BUILTINS=${JSON.stringify(builtins)};\n${js}</script></body></html>\n`;
const output = path.join(root, 'build/entropy-offline.html');
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, html);
console.log(`${output} (${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)} MB)`);
