// A signed-in playentry.org session for the CLI, made of the same requests the
// site makes: the sign-in mutation, then the page data that carries the
// `x-token` the site sends with every GraphQL request.

export const ENTRY = 'https://playentry.org';
export const MEDIA_CDN = 'https://entry-cdn.pstatic.net';

const SIGN_IN = `mutation SIGNIN_BY_USERNAME($username: String!, $password: String!, $rememberme: Boolean) {
  signinByUsername(username: $username, password: $password, rememberme: $rememberme) { id nickname }
}`;

export class EntryRequestError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) { super(message); this.status = status; }
}

export class EntrySession {
  readonly #request: typeof fetch;
  readonly #jar = new Map<string, string>();
  #csrf = '';
  #token = '';
  user?: { id: string; nickname: string };

  private constructor(request: typeof fetch) { this.#request = request; }

  /** Signs in with the credentials in ENTRY_USERNAME and ENTRY_PASSWORD. */
  static async fromEnvironment(request: typeof fetch = fetch): Promise<EntrySession> {
    const username = process.env.ENTRY_USERNAME;
    const password = process.env.ENTRY_PASSWORD;
    if (!username || !password) {
      throw new Error('엔트리 계정이 필요합니다. ENTRY_USERNAME과 ENTRY_PASSWORD 환경 변수를 지정하세요.');
    }
    return EntrySession.signIn(username, password, request);
  }

  static async signIn(username: string, password: string, request: typeof fetch = fetch): Promise<EntrySession> {
    const session = new EntrySession(request);
    const page = await session.#text('/signin');
    session.#csrf = csrfToken(page);
    const buildId = nextData(page)?.buildId;
    const data = await session.graphql<{ signinByUsername?: { id: string; nickname: string } }>(
      'SIGNIN_BY_USERNAME', SIGN_IN, { username, password, rememberme: false });
    if (!data.signinByUsername?.id) throw new Error('엔트리에 로그인하지 못했습니다.');
    session.user = data.signinByUsername;
    // The site reads its x-token from the page data of the next page it shows.
    if (typeof buildId !== 'string' || !/^[\w-]+$/.test(buildId)) throw new Error('엔트리 페이지 형식이 바뀌어 로그인을 마치지 못했습니다.');
    const props = JSON.parse(await session.#text(`/_next/data/${buildId}/ko.json`, { 'x-nextjs-data': '1' }));
    const token = findXToken(props);
    if (!token) throw new Error('엔트리 로그인 토큰을 받지 못했습니다.');
    session.#token = token;
    const csrf = findCsrf(props);
    if (csrf) session.#csrf = csrf;
    return session;
  }

  async graphql<T>(name: string, query: string, variables: unknown): Promise<T> {
    const response = this.#keep(await this.#request(`${ENTRY}/graphql/${name}`, {
      method: 'POST',
      headers: {
        ...this.#headers('/'),
        'content-type': 'application/json',
        'x-client-type': 'Client',
        ...(this.#token ? { 'x-token': this.#token } : {}),
      },
      body: JSON.stringify({ query, variables }),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    }));
    if (!response.ok) throw new EntryRequestError(`엔트리 요청 ${name}이 실패했습니다 (HTTP ${response.status}).`, response.status);
    const body = await response.json() as { data?: T; errors?: { statusCode?: number; message?: string }[] };
    const error = body.errors?.[0];
    if (error) {
      const status = error.statusCode;
      const reason = status === 429 ? (name === 'SIGNIN_BY_USERNAME' ? '자동 입력 방지 확인이 필요합니다. 브라우저에서 한 번 로그인한 뒤 다시 시도하세요.' : '요청이 너무 많습니다. 잠시 뒤 다시 시도하세요.')
        : status === 401 || status === 403 ? '권한이 없습니다.'
        : status === -1 || status === 402 ? '아이디나 비밀번호가 맞지 않습니다.'
        : error.message || `오류 ${status ?? ''}`.trim();
      throw new EntryRequestError(`엔트리 요청 ${name}: ${reason}`, status);
    }
    return body.data as T;
  }

  /** POSTs multipart form data to one of the site's /rest upload routes. */
  async upload(route: string, form: FormData, timeoutMs = 300_000): Promise<unknown> {
    const response = this.#keep(await this.#request(`${ENTRY}${route}`, {
      method: 'POST',
      headers: { ...this.#headers('/ws/new'), 'x-client-type': 'Client' },
      body: form,
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
    }));
    const text = await response.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch {}
    if (!response.ok) {
      const message = (body as { message?: string; errors?: { message?: string }[] })?.errors?.[0]?.message
        ?? (body as { message?: string })?.message ?? text.slice(0, 200);
      throw new EntryRequestError(`${route} 업로드가 실패했습니다 (HTTP ${response.status}): ${message}`, response.status);
    }
    return body;
  }

  #headers(referer: string): Record<string, string> {
    return {
      cookie: [...this.#jar].map(([key, value]) => `${key}=${value}`).join('; '),
      'csrf-token': this.#csrf,
      origin: ENTRY,
      referer: ENTRY + referer,
    };
  }

  async #text(path: string, extra: Record<string, string> = {}): Promise<string> {
    const response = this.#keep(await this.#request(ENTRY + path, {
      headers: { cookie: [...this.#jar].map(([key, value]) => `${key}=${value}`).join('; '), ...extra },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    }));
    if (!response.ok) throw new EntryRequestError(`엔트리 페이지 ${path}를 열지 못했습니다 (HTTP ${response.status}).`, response.status);
    return response.text();
  }

  // Like a browser: a cookie set empty or already expired is removed, not
  // sent back empty. Entry signs the session out when it sees an empty one.
  #keep(response: Response): Response {
    for (const line of response.headers.getSetCookie()) {
      const [pair = '', ...attributes] = line.split(';');
      const split = pair.indexOf('=');
      if (split <= 0) continue;
      const key = pair.slice(0, split).trim();
      const value = pair.slice(split + 1).trim();
      const expires = attributes.map(part => part.trim()).find(part => /^expires=/i.test(part));
      const maxAge = attributes.map(part => part.trim()).find(part => /^max-age=/i.test(part));
      const expired = (expires && Date.parse(expires.slice(8)) <= Date.now()) || (maxAge && Number(maxAge.slice(8)) <= 0);
      if (!value || expired) this.#jar.delete(key); else this.#jar.set(key, value);
    }
    return response;
  }
}

function csrfToken(html: string): string {
  const token = /<meta\s+name=["']csrf-token["']\s+content=["']([^"']+)["']/i.exec(html)?.[1];
  if (!token) throw new Error('엔트리의 요청 확인 값(csrf)을 찾지 못했습니다.');
  return token;
}

function nextData(html: string): { buildId?: unknown } | undefined {
  const json = /<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s.exec(html)?.[1];
  try { return json ? JSON.parse(json) : undefined; } catch { return undefined; }
}

function findXToken(value: unknown): string | undefined {
  return findKey(value, 'xToken');
}

function findCsrf(value: unknown): string | undefined {
  return findKey(value, 'csrfToken');
}

function findKey(value: unknown, key: string, depth = 0): string | undefined {
  if (!value || typeof value !== 'object' || depth > 8) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record[key] === 'string' && record[key]) return record[key] as string;
  for (const child of Object.values(record)) {
    const found = findKey(child, key, depth + 1);
    if (found) return found;
  }
  return undefined;
}
