import { Agent, buildConnector } from 'undici';
import type { Dispatcher } from 'undici';
import { socksConnector } from 'fetch-socks';

export const TELEGRAM_API_HOST = 'api.telegram.org';

/**
 * Telegram «Поделиться прокси»: `tg://socks?...`, веб-ссылка с теми же query-параметрами
 * `https://t.me/socks?server=...&port=...&user=...&pass=...`, либо классический `socks5://...`.
 */
function parseTelegramShareSocksUrl(trimmed: string): {
  host: string;
  port: number;
  userId?: string;
  password?: string;
} | null {
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const host = url.searchParams.get('server')?.trim() ?? '';
  const port = Number(url.searchParams.get('port') ?? '');
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) return null;

  const isTgScheme = url.protocol === 'tg:' && url.hostname === 'socks';
  const path = url.pathname.replace(/\/$/, '') || '/';
  const isTmeSocks =
    (url.hostname === 't.me' || url.hostname === 'telegram.me') && path === '/socks';
  if (!isTgScheme && !isTmeSocks) return null;

  const userId = url.searchParams.get('user')?.trim() || undefined;
  const password = url.searchParams.get('pass')?.trim() || undefined;
  return { host, port, userId, password };
}

export function parseTelegramSocksProxyUrl(raw: string): {
  host: string;
  port: number;
  userId?: string;
  password?: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const shareStyle = parseTelegramShareSocksUrl(trimmed);
  if (shareStyle) return shareStyle;

  if (trimmed.startsWith('socks5://') || trimmed.startsWith('socks://')) {
    try {
      const url = new URL(trimmed);
      const host = url.hostname.trim();
      const port = Number(url.port);
      if (!host || !Number.isInteger(port) || port <= 0) return null;
      const userId = url.username ? decodeURIComponent(url.username) : undefined;
      const password = url.password ? decodeURIComponent(url.password) : undefined;
      return { host, port, userId, password };
    } catch {
      return null;
    }
  }
  return null;
}

let socksDispatcherCached: Agent | undefined;
let fallbackDispatcherCached: Agent | undefined;
let defaultAgentCached: Agent | undefined;

function proxyUnavailable(error: Error): boolean {
  // socks wraps the original network error and preserves its message, not its code.
  return error.message === 'Proxy connection timed out' || error.message === 'ETIMEDOUT'
    || /^connect ETIMEDOUT\b/.test(error.message)
    || /^(?:connect|getaddrinfo) (?:ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN)\b/.test(error.message)
    || /^Socks5 proxy rejected connection - (?:ConnectionRefused|NetworkUnreachable|HostUnreachable)$/.test(error.message);
}

function proxyAgent(proxy: NonNullable<ReturnType<typeof parseTelegramSocksProxyUrl>>, allowDirect: boolean): Agent {
  const socks = socksConnector({ type: 5, ...proxy }, { timeout: allowDirect ? 3_000 : 30_000 });
  const upgrade = buildConnector({ timeout: 30_000 });
  const direct = buildConnector({
    timeout: 2_400, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 1_200,
  });
  return new Agent({
    // Undici can only write the HTTP request after this callback returns a socket.
    // Never retry a fetch: a timed-out POST may already have been delivered.
    connect(options, callback) {
      const canFallback = allowDirect && options.hostname === TELEGRAM_API_HOST
        && options.protocol === 'https:' && (!options.port || options.port === '443');
      // fetch-socks otherwise applies the same timeout to both SOCKS and TLS.
      // Ask only for the TCP tunnel. Always finish TLS before handing it to Undici.
      const tunnel = canFallback ? { ...options, protocol: 'tcp:', port: '443' } : options;
      socks(tunnel, (error, socket) => {
        if (!error) {
          if (canFallback) return upgrade({ ...options, httpSocket: socket }, callback);
          return callback(null, socket);
        }
        const unavailable = proxyUnavailable(error);
        if (canFallback && unavailable) {
          console.warn('[telegram-api-fetch] SOCKS unavailable before send, trying direct HTTPS');
          // A failed dial hasn't handed the socket to HTTP. Bound retries to the
          // connect phase, well within the caller's request timeout.
          const dial = (remaining: number): void => {
            direct(options, (err, connected) => {
              if (!err) return callback(null, connected);
              const code = (err as NodeJS.ErrnoException).code;
              if (remaining && (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT')) {
                return dial(remaining - 1);
              }
              callback(err, null);
            });
          };
          return dial(2);
        }
        // SocksClientError.options contains the proxy credentials.
        console.warn('[telegram-api-fetch] SOCKS connection failed', unavailable ? 'unreachable' : 'handshake or timeout');
        callback(new Error('Telegram SOCKS connection failed'), null);
      });
    },
  });
}

function getTelegramApiDispatcher(): Dispatcher {
  const raw =
    process.env.TELEGRAM_SOCKS_PROXY_URL?.trim() ||
    process.env.TELEGRAM_PROXY_SOCKS_URL?.trim() ||
    '';
  if (raw) {
    const parsed = parseTelegramSocksProxyUrl(raw);
    if (!parsed) {
      console.error('[telegram-api-fetch] Invalid SOCKS proxy configuration');
      throw new Error('Invalid SOCKS proxy configuration');
    }
    if (process.env.TELEGRAM_SOCKS_DIRECT_FALLBACK === '1') {
      fallbackDispatcherCached ??= proxyAgent(parsed, true);
      return fallbackDispatcherCached;
    }
    socksDispatcherCached ??= proxyAgent(parsed, false);
    return socksDispatcherCached;
  }

  if (!defaultAgentCached) {
    defaultAgentCached = new Agent({
      connect: {
        timeout: 30_000,
      },
      autoSelectFamily: true,
    });
  }
  return defaultAgentCached;
}

function resolveRequestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * Fetch to Telegram Bot API: uses SOCKS proxy when `TELEGRAM_SOCKS_PROXY_URL` or
 * `TELEGRAM_PROXY_SOCKS_URL` is set (Next.js site must use the same proxy as the long-poll бот
 * when `api.telegram.org` is blocked). Otherwise uses undici with `autoSelectFamily` for stable
 * direct connections.
 */
export async function telegramApiFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  const urlStr = resolveRequestUrl(input);
  if (!URL.canParse(urlStr) || new URL(urlStr).origin !== `https://${TELEGRAM_API_HOST}`) {
    return fetch(input, init);
  }
  try {
    // Next's tracing wrapper records the complete URL (including /bot<TOKEN>/)
    // and can drop dispatcher for Request inputs. Node bots use plain fetch.
    const send = (fetch as typeof fetch & { _nextOriginalFetch?: typeof fetch })._nextOriginalFetch ?? fetch;
    return await send(input, {
      ...init,
      redirect: 'error',
      dispatcher: getTelegramApiDispatcher(),
    } as RequestInit & { dispatcher: Dispatcher });
  } catch (error) {
    // Callers may log this exception. Never forward a raw URL, proxy settings or cause.
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new DOMException('Telegram API request aborted', error.name);
    }
    throw new Error('Telegram API request failed');
  }
}
