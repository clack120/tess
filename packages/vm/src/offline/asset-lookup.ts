// An Entry asset can refer to an archive path with an additional URL prefix.
// Accept a suffix only when exactly one archive path matches, as ambiguous
// paths must not silently select the wrong image or sound.
export function uniqueAssetSuffix<T>(files: ReadonlyMap<string, T>, url: string): T | undefined {
  let found: T | undefined;
  let matched = false;
  for (let slash = url.indexOf('/'); slash !== -1; slash = url.indexOf('/', slash + 1)) {
    const suffix = url.slice(slash + 1);
    if (!files.has(suffix)) continue;
    if (matched) return undefined;
    matched = true;
    found = files.get(suffix);
  }
  return found;
}
