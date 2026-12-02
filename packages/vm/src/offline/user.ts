import { GUEST, type EntryUser } from '../runtime/engine.ts';

// Missing fields retain Entry's guest value; an explicitly empty value stays empty.
export function offlineUser(search: string): EntryUser | null {
  const params = new URLSearchParams(search);
  if (!params.has('username') && !params.has('nickname')) return null;
  return { id: params.get('username') ?? GUEST, nickname: params.get('nickname') ?? GUEST };
}
