import { entryArchiveBytes } from '@entropy/core/entry-archive';

// The extension and userscript both start this worker from a Blob URL.
export function localArchiveWorker(archive: typeof entryArchiveBytes): void {
  const scope = globalThis as unknown as {
    onmessage: ((event: MessageEvent) => void) | null;
    postMessage(message: unknown, transfer?: Transferable[]): void;
  };
  const files = new Map<number, { resolve(blob?: Blob): void; reject(error: Error): void }>();
  function read(id: number): Promise<Blob | undefined> {
    return new Promise((resolve, reject) => {
      files.set(id, { resolve, reject });
      scope.postMessage({ type: 'asset', id });
    });
  }
  async function build(project: unknown, names: string[]): Promise<void> {
    for await (const chunk of archive(project, names, read, (done, total) => {
      scope.postMessage({ type: 'progress', done, total });
    })) {
      const bytes = chunk.slice().buffer;
      scope.postMessage({ type: 'chunk', bytes }, [bytes]);
    }
    scope.postMessage({ type: 'done' });
  }
  scope.onmessage = event => {
    const data = event.data;
    if (data.type === 'start') {
      void build(data.project, data.names).catch(error => scope.postMessage({ type: 'error', message: String(error?.message ?? error) }));
    } else if (data.type === 'asset') {
      const waiting = files.get(data.id);
      files.delete(data.id);
      if (data.error) waiting?.reject(new Error(data.error)); else waiting?.resolve(data.blob);
    }
  };
}

export function localArchiveWorkerSource(): string {
  return `(${localArchiveWorker.toString()})(${entryArchiveBytes.toString()})`;
}
