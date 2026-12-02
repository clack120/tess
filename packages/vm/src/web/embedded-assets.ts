// The single-file userscript stores its optional AI runtimes compressed.
// Ordinary extension and offline exports use their existing local asset paths.
const pending = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();

export function hasCompressedAssets(): boolean {
  return !!(window as unknown as { __entropyCompressedAssets?: Record<string, string> }).__entropyCompressedAssets;
}

export function hasCompressedAsset(name: string): boolean {
  const assets = (window as unknown as { __entropyCompressedAssets?: Record<string, string> }).__entropyCompressedAssets;
  return !!assets && Object.prototype.hasOwnProperty.call(assets, name);
}

export function unpackAsset(name: string): Promise<Uint8Array<ArrayBuffer>> {
  const existing = pending.get(name);
  if (existing) return existing;
  const assets = (window as unknown as { __entropyCompressedAssets?: Record<string, string> }).__entropyCompressedAssets;
  const encoded = assets?.[name];
  if (!encoded) return Promise.reject(new Error(`내장 AI 파일이 없습니다: ${name}`));
  const loading = (async () => {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    if (typeof DecompressionStream === 'undefined') {
      const fallback = (window as unknown as { __entropyGunzip?: (data: Uint8Array) => Uint8Array }).__entropyGunzip;
      if (!fallback) throw new Error('이 브라우저에서는 내장 AI 파일의 압축을 풀 수 없습니다.');
      return new Uint8Array(fallback(bytes));
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  })().catch(error => { pending.delete(name); throw error; });
  pending.set(name, loading);
  return loading;
}
