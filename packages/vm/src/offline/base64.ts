// Built-ins are generated from binary files at build time and always use padded Base64.
// Native decoding avoids allocating a binary string; older browsers use a direct copy.
export function decodeOfflineBase64(encoded: string): Uint8Array {
  const native = (Uint8Array as typeof Uint8Array & { fromBase64?: (input: string) => Uint8Array }).fromBase64;
  if (native) {
    try { return native.call(Uint8Array, encoded); }
    catch { /* Let atob preserve the existing error behavior for malformed data. */ }
  }
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
