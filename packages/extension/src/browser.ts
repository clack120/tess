// Both browser APIs support promises; keep only the types used here.

export interface StorageChange {
  newValue?: unknown;
  oldValue?: unknown;
}

export interface ExtensionApi {
  storage: {
    local: {
      get(defaults: Record<string, unknown>): Promise<Record<string, unknown>>;
      set(values: Record<string, unknown>): Promise<void>;
    };
    onChanged: {
      addListener(
        listener: (changes: Record<string, StorageChange>, area: string) => void,
      ): void;
    };
  };
  runtime: {
    getURL(path: string): string;
    sendMessage?(message: unknown): Promise<unknown>;
    onMessage?: {
      addListener(
        listener: (
          message: unknown,
          sender: unknown,
          sendResponse: (response: unknown) => void,
        ) => boolean | undefined,
      ): void;
    };
  };
}

const globals = globalThis as unknown as { browser?: ExtensionApi; chrome?: ExtensionApi };

export const api = (globals.browser ?? globals.chrome) as ExtensionApi;

export const ENABLED_KEY = 'enabled';
export const SVG_KEY = 'svg';
export const CACHE_KEY = 'assetCache';
export const CACHE_CLEAR_KEY = 'assetCacheClear';
export const CACHE_SIZE_KEY = 'assetCacheSize';
// '' uses Entry's speech recognition server; otherwise a local transcription server URL.
export const STT_SERVER_KEY = 'sttServer';
// No popup control yet; set this storage key to false to let Escape reach the browser and page.
export const ESCAPE_KEY = 'grabEscape';

export interface Settings {
  enabled: boolean;
  svg: boolean;
  cache: boolean;
  cacheClear: number;
  escape: boolean;
  sttServer: string;
}

export async function readSettings(): Promise<Settings> {
  const stored = await api.storage.local.get({
    [ENABLED_KEY]: true,
    [SVG_KEY]: true,
    [CACHE_KEY]: false,
    [CACHE_CLEAR_KEY]: 0,
    [ESCAPE_KEY]: true,
    [STT_SERVER_KEY]: '',
  });
  return {
    enabled: stored[ENABLED_KEY] !== false,
    svg: stored[SVG_KEY] !== false,
    cache: stored[CACHE_KEY] === true,
    cacheClear: Number(stored[CACHE_CLEAR_KEY]) || 0,
    escape: stored[ESCAPE_KEY] !== false,
    sttServer: typeof stored[STT_SERVER_KEY] === 'string' ? stored[STT_SERVER_KEY] : '',
  };
}

export async function write(key: string, value: boolean | string): Promise<void> {
  await api.storage.local.set({ [key]: value });
}
