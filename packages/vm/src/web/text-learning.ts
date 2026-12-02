import type { MorphAnalyzer } from '../runtime/text-learning.ts';
import { hasCompressedAsset, hasCompressedAssets, unpackAsset } from './embedded-assets.ts';

type KhaiiiApi = { initialize(options: { resourceProvider: string; resourceRoot: string }): Promise<MorphAnalyzer> };
let analyzer: Promise<MorphAnalyzer> | undefined;

// Load the analyzer only when an AI text block actually runs.
export function loadTextAnalyzer(): Promise<MorphAnalyzer> {
  if (!analyzer) {
    analyzer = (async () => {
      const scriptHost = document.querySelector<HTMLScriptElement>('script[data-entropy-khaiii-root]');
      const globals = window as unknown as { Khaiii?: KhaiiiApi; __entropyKhaiiiScript?: string; __entropyKhaiiiRoot?: string; __entropyKhaiiiAssets?: Record<string, string> };
      let root = globals.__entropyKhaiiiRoot ?? scriptHost?.dataset.entropyKhaiiiRoot ?? new URL('./vm/khaiii/', document.baseURI).href;
      if (globals.__entropyKhaiiiAssets || hasCompressedAssets()) {
        // The userscript is a single file, so supply its embedded assets through
        // a narrowly scoped fetch bridge without changing other page requests.
        const files = globals.__entropyKhaiiiAssets;
        const compressed = hasCompressedAssets();
        root = new URL('/__entropy_khaiii__/', document.baseURI).href;
        globals.__entropyKhaiiiRoot = root;
        const prefix = root;
        const previousFetch = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
          const absolute = new URL(url, document.baseURI).href;
          const name = absolute.startsWith(prefix) ? absolute.slice(prefix.length) : undefined;
          const encoded = name ? files?.[name] : undefined;
          if (!name || (!encoded && !(compressed && hasCompressedAsset(`khaiii/${name}`)))) return previousFetch(input, init);
          const bytes = encoded ? Promise.resolve(Uint8Array.from(atob(encoded), char => char.charCodeAt(0))) : unpackAsset(`khaiii/${name}`);
          return bytes.then(value => new Response(value, { headers: { 'content-type': absolute.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream' } }));
        };
        const code = (files ? atob(files['khaiii.js']!) : new TextDecoder().decode(await unpackAsset('khaiii/khaiii.js'))).replaceAll('libkhaiii.wasm', `${prefix}libkhaiii.wasm`);
        globals.__entropyKhaiiiScript = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
        delete globals.__entropyKhaiiiAssets;
      }
      if (!globals.Khaiii) {
        await new Promise<void>((resolve, reject) => {
          const script = document.createElement('script');
          script.src = globals.__entropyKhaiiiScript ?? `${root}khaiii.js`;
          script.onload = () => resolve();
          script.onerror = () => reject(new Error('한국어 형태소 분석기를 불러오지 못했습니다.'));
          document.head.appendChild(script);
        });
      }
      if (!globals.Khaiii) throw new Error('한국어 형태소 분석기를 초기화하지 못했습니다.');
      return globals.Khaiii.initialize({ resourceProvider: 'webfs', resourceRoot: `${root}resources` });
    })().catch(error => { analyzer = undefined; throw error; });
  }
  return analyzer;
}
