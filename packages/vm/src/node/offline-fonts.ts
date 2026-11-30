import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { ENTRY_FONT_STYLES } from '@entropy/player';

interface Face { family: string; weight: string; style: string; range: string; url: string }

// Cache each response atomically so interrupted builds reuse completed downloads.
export async function offlineFonts(root: string): Promise<string> {
  const cache = path.join(root, 'build/offline-fonts');
  fs.mkdirSync(cache, { recursive: true });
  async function get(url: string): Promise<Buffer> {
    const name = createHash('sha256').update(url).digest('hex');
    const file = path.join(cache, name);
    if (fs.existsSync(file)) return fs.readFileSync(file);
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`글꼴 다운로드 실패 (${response.status}): ${url}`);
    const data = Buffer.from(await response.arrayBuffer());
    if (!data.length) throw new Error(`글꼴 응답이 비어 있습니다: ${url}`);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, file);
    return data;
  }
  async function pool<T, R>(items: T[], job: (item: T) => Promise<R>): Promise<R[]> {
    const results: R[] = [];
    let next = 0, done = 0;
    await Promise.all(Array.from({ length: Math.min(items.length, 8) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await job(items[i]);
        done++;
        if (done === items.length || done % 10 === 0) console.log(`글꼴 ${done}/${items.length} (캐시: ${cache})`);
      }
    }));
    return results;
  }
  // Entry's current Nanum Gothic CSS is split into hundreds of subsets; Google's
  // early-access CSS exposes complete files for the same family and weights.
  const styles = ['https://fonts.googleapis.com/earlyaccess/nanumgothic.css', ...ENTRY_FONT_STYLES.slice(1)];
  const css = await pool(styles, async url => (await get(url)).toString('utf8'));
  const faces: Face[] = [];
  for (const sheet of css) {
    for (const match of sheet.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
      const block = match[1];
      const family = /font-family\s*:\s*['"]?([^;'"\n]+)/i.exec(block)?.[1]?.trim();
      const url = /url\(\s*['"]?([^)'"\s]+)['"]?\s*\)/i.exec(block)?.[1];
      if (!family || !url) throw new Error('글꼴 CSS에 글꼴 이름이나 주소가 없습니다.');
      faces.push({ family, url, weight: /font-weight\s*:\s*([^;]+)/i.exec(block)?.[1]?.trim() ?? 'normal',
        style: /font-style\s*:\s*([^;]+)/i.exec(block)?.[1]?.trim() ?? 'normal',
        range: /unicode-range\s*:\s*([^;]+)/i.exec(block)?.[1]?.trim() ?? '' });
    }
  }
  if (!faces.length) throw new Error('엔트리 글꼴을 찾지 못했습니다.');
  const bytes = await pool(faces, face => get(face.url));
  return faces.map((face, i) => {
    const extension = new URL(face.url).pathname.split('.').at(-1)?.toLowerCase();
    const format = extension === 'woff2' ? 'woff2' : extension === 'woff' ? 'woff' : extension === 'ttf' ? 'truetype' : '';
    if (!format) throw new Error(`지원하지 않는 글꼴 형식: ${face.url}`);
    const type = extension === 'ttf' ? 'font/ttf' : `font/${extension}`;
    return `@font-face{font-family:${JSON.stringify(face.family)};font-style:${face.style};font-weight:${face.weight};src:url(data:${type};base64,${bytes[i].toString('base64')}) format('${format}');${face.range ? `unicode-range:${face.range};` : ''}}`;
  }).join('\n');
}
