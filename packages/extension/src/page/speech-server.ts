// The content script mirrors the popup's local speech recognition server here.
export function speechServer(): string {
  return document.documentElement.dataset.entropyStt ?? '';
}
