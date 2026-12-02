// Local archives may carry the model. Only accept a same-origin path matching
// the validated Entry model; otherwise use Entry's upload server directly.
export async function fetchModel(learning: Record<string, unknown>, path: string, fetcher: typeof fetch): Promise<Response> {
  const name = `${path}/model.json`;
  const local = learning._entropyModelUrl;
  if (typeof local === 'string' && [ `/${name}`, `/uploads/${name}`, `assets/${name}`, `assets/uploads/${name}` ].includes(local)) {
    try {
      const response = await fetcher(local);
      if (response.ok) return response;
      await response.body?.cancel().catch(() => {});
    } catch { /* Fall back to Entry when the local copy cannot be read. */ }
  }
  return fetcher(`https://playentry.org/uploads/${name}`);
}
