import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const ENTRY_URL = 'https://playentry.org/lib/entry-js/dist/entry.min.js';
const BASELINE = new URL('../.github/entryjs-baseline.json', import.meta.url);
const SHA = /^[a-f0-9]{64}$/;

// Hash the deployed body, not ETag or a timestamp: caches may change headers independently.
export async function deploymentHash(fetcher = fetch) {
  const response = await fetcher(ENTRY_URL, { redirect: 'error', signal: AbortSignal.timeout(60000),
    headers: { 'cache-control': 'no-cache', accept: 'application/javascript' } });
  if (!response.ok) throw new Error(`EntryJS download failed: HTTP ${response.status}`);
  const type = response.headers.get('content-type') ?? '';
  if (!/javascript|ecmascript/i.test(type)) throw new Error(`EntryJS returned unexpected content type: ${type}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length < 1_000_000) throw new Error(`EntryJS response is unexpectedly small: ${bytes.length} bytes`);
  return createHash('sha256').update(bytes).digest('hex');
}

export async function notifyChange({ hash, baseline, generation, referenceVersion, currentVersion, declaredVersion, repository, token, fetcher = fetch }) {
  if (!SHA.test(hash) || !SHA.test(baseline) || !/^[a-f0-9]{32}$/.test(generation ?? '')) throw new Error('Invalid baseline or SHA-256');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository ?? '') || !token) throw new Error('GitHub repository and token are required');
  const api = `https://api.github.com/repos/${repository}/issues`;
  const headers = { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
  const markerPattern = /<!-- entryjs-deployment-v3:(\d+):([a-f0-9]{32}):([a-f0-9]{64}):([a-f0-9]{64}):([a-f0-9]{64}) -->/;
  let latest = null;
  // An issue is both the notification and the durable checkpoint. Closed issues count too.
  for (let page = 1; page <= 1000; page++) {
    const response = await fetcher(`${api}?state=all&per_page=100&page=${page}`, { headers });
    if (!response.ok) throw new Error(`GitHub issue lookup failed: HTTP ${response.status}`);
    const items = await response.json();
    if (!Array.isArray(items)) throw new Error('Unexpected GitHub issue response');
    for (const item of items) {
      if (item.pull_request || typeof item.body !== 'string') continue;
      const match = item.body.match(markerPattern);
      if (!match) continue;
      const sequence = Number(match[1]);
      if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Invalid deployment issue sequence');
      if (!latest || sequence > latest.sequence) latest = { sequence, generation: match[2], baseline: match[3], current: match[5] };
    }
    if (items.length < 100) break;
    if (page === 1000) throw new Error('GitHub issue pagination limit reached');
  }
  // Updating the checked-in baseline deliberately starts comparison from that new value.
  const previous = latest && latest.baseline === baseline && latest.generation === generation ? latest.current : baseline;
  if (hash === previous) return 'unchanged';
  const sequence = (latest?.sequence ?? 0) + 1;
  if (!Number.isSafeInteger(sequence)) throw new Error('Deployment issue sequence overflow');
  const marker = `<!-- entryjs-deployment-v3:${sequence}:${generation}:${baseline}:${previous}:${hash} -->`;
  const body = `${marker}\nEntryJS 배포 파일이 마지막 확인 이후 바뀌었습니다.\n\n- 기준 SHA-256: \`${baseline}\`\n- 직전 SHA-256: \`${previous}\`\n- 현재 SHA-256: \`${hash}\`\n- 기준 기록 당시 비교용 @entrylabs/entry lockfile 버전: \`${referenceVersion}\`\n- 현재 비교용 @entrylabs/entry lockfile 버전: \`${currentVersion}\` (선언 범위: \`${declaredVersion}\`)\n- 파일: ${ENTRY_URL}\n\n배포 파일이 이 npm 버전과 일치한다는 뜻은 아닙니다. 이 검사는 entry.min.js만 확인하며 앱의 다른 청크와 리소스는 감시하지 않습니다. 변경 내용을 검토한 뒤 기준 갱신 방법은 README를 확인하세요.`;
  const response = await fetcher(api, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ title: `EntryJS 배포 변경 감지: ${hash.slice(0, 12)}`, body, assignees: [repository.split('/')[0]] }) });
  if (!response.ok) throw new Error(`GitHub issue creation failed: HTTP ${response.status}`);
  return 'reported';
}

export function lockVersion(lock) {
  const match = lock.match(/^    "@entrylabs\/entry": \["@entrylabs\/entry@([^"]+)"/m);
  if (!match) throw new Error('Cannot find @entrylabs/entry in bun.lock');
  return match[1];
}

async function main() {
  const lock = await readFile(new URL('../bun.lock', import.meta.url), 'utf8');
  const currentVersion = lockVersion(lock);
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const declaredVersion = manifest.devDependencies?.['@entrylabs/entry'];
  if (typeof declaredVersion !== 'string') throw new Error('Missing @entrylabs/entry dependency');
  const hash = await deploymentHash();
  if (process.argv.includes('--update-baseline')) {
    const temporary = new URL(`./entryjs-baseline.${process.pid}.tmp`, BASELINE);
    try {
      await writeFile(temporary, JSON.stringify({ url: ENTRY_URL, sha256: hash, generation: randomUUID().replaceAll('-', ''), referenceVersion: currentVersion }, null, 2) + '\n', { flag: 'wx' });
      await rename(temporary, BASELINE);
    } finally {
      const { rm } = await import('node:fs/promises');
      await rm(temporary, { force: true });
    }
    console.log(`EntryJS baseline updated: ${hash}`);
    return;
  }
  if (process.argv.includes('--print')) { console.log(hash); return; }
  const baseline = JSON.parse(await readFile(BASELINE, 'utf8'));
  if (baseline.url !== ENTRY_URL || !SHA.test(baseline.sha256 ?? '') || typeof baseline.referenceVersion !== 'string' || !/^[a-f0-9]{32}$/.test(baseline.generation ?? '')) throw new Error('Invalid EntryJS baseline');
  const result = await notifyChange({ hash, baseline: baseline.sha256, generation: baseline.generation, referenceVersion: baseline.referenceVersion, currentVersion, declaredVersion, repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN });
  console.log(`EntryJS deployment check: ${result} (${hash})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
