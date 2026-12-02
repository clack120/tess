export interface EntryArchiveAsset {
  name: string;
  url: string;
  label: string;
  optional?: true;
}

// TensorFlow's model manifest lists the binary files needed for inference.
// Restrict shards to simple filenames adjacent to the validated model path.
export function imageModelAssets(work: { learning?: unknown }, origin: string, manifest: unknown): EntryArchiveAsset[] {
  const learning = work.learning as { type?: unknown; isActive?: unknown; url?: unknown } | undefined;
  if ((learning?.type !== 'image' && learning?.type !== 'regression' && learning?.type !== 'logisticRegression') || learning.isActive === false || typeof learning.url !== 'string') return [];
  const folder = learning.url.replace(/^\/+|\/+$/g, '');
  if (!/^learning\/models\/[\w/-]+$/.test(folder) || folder.split('/').includes('..')) throw new Error('AI 이미지 모델 주소가 올바르지 않습니다.');
  const groups = (manifest as { weightsManifest?: unknown } | null)?.weightsManifest;
  if (!Array.isArray(groups)) throw new Error('AI 이미지 모델의 가중치 목록이 올바르지 않습니다.');
  const names = new Set<string>();
  for (const group of groups) {
    if (!Array.isArray(group?.paths)) throw new Error('AI 이미지 모델의 가중치 목록이 올바르지 않습니다.');
    for (const item of group.paths) {
      if (typeof item !== 'string' || !/^(?:\.\/)?[\w.-]+$/.test(item) || item.includes('..')) throw new Error('AI 이미지 모델의 가중치 경로가 올바르지 않습니다.');
      names.add(item.replace(/^\.\//, ''));
      if (names.size > 1024) throw new Error('AI 이미지 모델의 가중치 파일이 너무 많습니다.');
    }
  }
  return ['model.json', ...names].map(name => ({ name: `${folder}/${name}`, url: `${origin}/uploads/${folder}/${name}`, label: 'AI 이미지 학습 모델' }));
}

export function entryArchiveProject<T extends { objects: unknown[] }>(work: T, origin: string) {
  const assets = new Map<string, EntryArchiveAsset>();
  const path = (hash: string, kind: string, ext: string) => `temp/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${kind}/${hash}.${ext}`;
  const upload = (hash: string, kind: string, ext: string) =>
    `${origin}/uploads/${hash.slice(0, 2)}/${hash.slice(2, 4)}/${kind ? kind + '/' : ''}${hash}.${ext}`;
  const source = (value: unknown): URL | undefined => {
    if (typeof value !== 'string') return undefined;
    try {
      const url = new URL(value, origin);
      if (url.origin === origin && !url.username && !url.password && url.pathname.startsWith('/uploads/')) return url;
    } catch {}
    return undefined;
  };
  const add = (name: string, url: string, label: string, optional?: true) => {
    const old = assets.get(name);
    if (old && old.url !== url) throw new Error(`서로 다른 미디어의 파일명이 같습니다: ${name}`);
    assets.set(name, { name, url, label, optional });
    return name;
  };
  const filename = (value: unknown, label: string) => {
    if (typeof value !== 'string' || !/^[a-z0-9]{4,100}$/i.test(value)) {
      throw new Error(`${label}: 원본 미디어 파일명이 없거나 올바르지 않습니다.`);
    }
    return value;
  };
  const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
  // Entry's server archive omits trained models. Include supported models in locally
  // assembled archives so the offline player can use the same saved classifier.
  const learning = record((work as { learning?: unknown }).learning);
  if ((learning?.type === 'text' || learning?.type === 'number' || learning?.type === 'decisionTree' || learning?.type === 'svm') && learning.isActive !== false && typeof learning.url === 'string') {
    const modelPath = learning.url.replace(/^\/+|\/+$/g, '');
    if (/^learning\/models\/[\w/-]+$/.test(modelPath) && !modelPath.split('/').includes('..')) {
      add(`${modelPath}/model.json`, `${origin}/uploads/${modelPath}/model.json`, `AI ${learning.type === 'text' ? '텍스트' : learning.type === 'number' ? '숫자' : learning.type === 'svm' ? 'SVM' : '결정 트리'} 학습 모델`);
    }
  }
  const objects = work.objects.map(value => {
    const object = record(value);
    const sprite = record(object?.sprite);
    if (!object || !sprite) return value;
    const label = (asset: Record<string, unknown>, kind: string) =>
      `오브젝트 '${object.name ?? object.id}'의 ${kind} '${asset.name ?? asset.id}'`;
    const pictures = Array.isArray(sprite.pictures) ? sprite.pictures.map(value => {
      const picture = record(value);
      if (!picture) return value;
      const name = label(picture, '모양');
      const hash = filename(picture.filename, name);
      const ext = picture.imageType === 'svg' ? 'svg' : 'png';
      const fileurl = add(path(hash, 'image', ext), source(picture.fileurl)?.href ?? upload(hash, 'image', ext), name);
      add(path(hash, 'thumb', 'png'), upload(hash, 'thumb', 'png'), `${name} (썸네일)`, true);
      const pngurl = ext === 'svg'
        ? add(path(hash, 'image', 'png'), source(picture.pngurl)?.href ?? upload(hash, 'image', 'png'), `${name} (그림 사본)`)
        : undefined;
      return { ...picture, fileurl, ...(pngurl ? { pngurl } : {}) };
    }) : sprite.pictures;
    const sounds = Array.isArray(sprite.sounds) ? sprite.sounds.map(value => {
      const sound = record(value);
      // Entry exports empty sound slots without a corresponding file.
      if (!sound || (!sound.filename && !sound.duration && !sound.fileurl && !sound.path)) return value;
      const name = label(sound, '소리');
      const hash = filename(sound.filename, name);
      const carried = source(sound.fileurl);
      const suffix = carried && /\.([a-z0-9]{1,8})$/i.exec(carried.pathname)?.[1];
      const ext = String(sound.ext ?? suffix ?? 'mp3').replace(/^\./, '');
      if (!/^[a-z0-9]{1,8}$/i.test(ext)) throw new Error(`소리 확장자를 확인해주세요: ${ext}`);
      return { ...sound, fileurl: add(path(hash, 'sound', ext), carried?.href ?? upload(hash, '', ext), name) };
    }) : sprite.sounds;
    return { ...object, sprite: { ...sprite, pictures, sounds } };
  });
  return {
    project: { ...work, objects, isopen: true, recentLikeCnt: 0, childCnt: 0, visit: 0, likeCnt: 0, comment: 0 },
    assets: [...assets.values()],
  };
}

// Keep this function self-contained so it can run inside the browser download worker.
export async function* entryArchiveBytes(
  project: unknown,
  names: string[],
  read: (id: number) => Promise<Blob | undefined>,
  progress?: (done: number, total: number) => void,
  mtime = Math.floor(Date.now() / 1000),
  parallel = 6,
): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder();
  const block = 512;
  function header(name: string, size: number): Uint8Array<ArrayBuffer> {
    const bytes = new Uint8Array(block);
    const write = (value: string, offset: number, length: number) => {
      const encoded = encoder.encode(value);
      if (encoded.length > length) throw new Error(`파일 경로가 너무 깁니다: ${name}`);
      bytes.set(encoded, offset);
    };
    const octal = (value: number, width: number) => {
      const digits = value.toString(8);
      return digits.length <= width - 2 ? digits.padStart(width - 2, '0') + ' \0' : digits + '\0';
    };
    const directory = name.endsWith('/');
    const path = directory ? name.slice(0, -1) : name;
    if (encoder.encode(name).length > 100) {
      const separator = path.lastIndexOf('/');
      write(name.slice(separator + 1), 0, 100);
      write(name.slice(0, separator), 345, 155);
    } else {
      write(name, 0, 100);
    }
    write(octal(directory ? 0o755 : 0o644, 8), 100, 8);
    write(octal(size, 12), 124, 12);
    if (!directory) write(mtime.toString(8).padStart(11, '0') + '\0', 136, 12);
    write(directory ? '5' : '0', 156, 1);
    write('ustar\0' + '00', 257, 8);
    write(octal(0, 8), 329, 8);
    write(octal(0, 8), 337, 8);
    bytes.fill(32, 148, 156);
    const checksum = bytes.reduce((sum, value) => sum + value, 0);
    write(octal(checksum, 8), 148, 8);
    return bytes;
  }
  async function* contents(name: string, blob: Blob): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    yield header(name, blob.size);
    const reader = blob.stream().getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        yield value;
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (blob.size % block) yield new Uint8Array(block - blob.size % block);
  }
  async function* tar(): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    const projectName = 'temp/project.json';
    const entries = new Map<string, number>([[projectName, -1], ['temp/', -1]]);
    names.forEach((name, id) => {
      entries.set(name, id);
      for (let slash = name.lastIndexOf('/'); slash > 0; slash = name.lastIndexOf('/', slash - 1)) {
        const directory = name.slice(0, slash + 1);
        if (entries.has(directory)) break;
        entries.set(directory, -1);
      }
    });
    const ordered = [...entries].map(([name, id]) => ({ name, id, depth: name.replace(/\/$/, '').split('/').length }));
    ordered.sort((a, b) => a.depth - b.depth || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    const assets = ordered.filter(entry => entry.id >= 0);
    const pending = new Map<number, Promise<Blob | undefined>>();
    const prefetch = (index: number) => {
      const entry = assets[index];
      if (!entry) return;
      const job = read(entry.id);
      job.catch(() => {});
      pending.set(entry.id, job);
    };
    for (let index = 0; index < parallel; index++) prefetch(index);
    let done = 0;
    for (const { name, id } of ordered) {
      if (name === projectName) {
        yield* contents(name, new Blob([JSON.stringify(project)]));
      } else if (id === -1) {
        yield header(name, 0);
      } else {
        const blob = await pending.get(id);
        pending.delete(id);
        if (blob) yield* contents(name, blob);
        prefetch(done + parallel);
        progress?.(++done, names.length);
      }
    }
    yield new Uint8Array(block * 2);
  }
  const iterator = tar();
  const reader = new ReadableStream<BufferSource>({
    async pull(controller) {
      try {
        const next = await iterator.next();
        if (next.done) controller.close(); else controller.enqueue(next.value);
      } catch (error) { controller.error(error); }
    },
    async cancel() { await iterator.return(undefined); },
  }).pipeThrough(new CompressionStream('gzip')).getReader();
  const prefix = new Uint8Array(10);
  let prefixLength = 0;
  let complete = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let start = 0;
      if (prefixLength < prefix.length) {
        start = Math.min(prefix.length - prefixLength, value.length);
        prefix.set(value.subarray(0, start), prefixLength);
        prefixLength += start;
        if (prefixLength < prefix.length) continue;
        if (prefix[3] !== 0) throw new Error('gzip 헤더 형식이 변경되었습니다.');
        prefix.fill(0, 4, 9);
        prefix[9] = 255;
        yield prefix;
      }
      if (start < value.length) yield value.subarray(start);
    }
    complete = true;
  } finally {
    if (!complete) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
