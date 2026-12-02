// Offline archives can supply Pixi with image bytes without copying them
// through Response.blob()'s stream. Ordinary fetch responses are unchanged.
import { fetchAsset } from './fetch-retry.ts';
type LocalImage = { data: Uint8Array; type: string };
type LocalImageLookup = (url: string) => LocalImage | undefined;
let lookup: LocalImageLookup | undefined;

export function setLocalPixiImageLookup(value: LocalImageLookup | undefined): void {
  lookup = value;
}

export function localPixiImageResponse(url: string, signal?: AbortSignal): Response | null {
  const image = lookup?.(url);
  if (!image || !/^image\/(?:png|jpeg|webp|avif)$/i.test(image.type)) return null;
  signal?.throwIfAborted();
  const blob = new Blob([image.data as Uint8Array<ArrayBuffer>], { type: image.type });
  const response = new Response(blob, { headers: { 'content-type': image.type } });
  const read = response.blob;
  response.blob = function () {
    // Defer to the browser for already consumed or locked bodies and calls
    // with a different receiver. The local body is always a Blob stream.
    if (this !== response || response.bodyUsed || response.body?.locked) return read.call(this);
    if (signal?.aborted) return Promise.reject(signal.reason);
    const cancelled = response.body?.cancel();
    void cancelled?.catch(() => undefined);
    return Promise.resolve(blob);
  };
  return response;
}

// Pixi's adapter follows fetch's promise contract even if an offline lookup
// rejects an invalid URL or an already aborted request synchronously.
export function fetchPixiAsset(url: string, signal?: AbortSignal): Promise<Response> {
  try {
    const local = localPixiImageResponse(url, signal);
    return local ? Promise.resolve(local) : fetchAsset(url, signal);
  } catch (error) {
    return Promise.reject(error);
  }
}
