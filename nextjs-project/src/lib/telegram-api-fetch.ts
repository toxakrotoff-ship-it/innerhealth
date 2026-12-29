import { Agent, buildConnector } from 'undici';
import type { Dispatcher } from 'undici';
import type { Socket } from 'node:net';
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

type Agents = { socks?: Agent; fallback?: Agent; direct?: Agent };
const apiAgents: Agents = {};
const pollingAgents: Agents = {};
const MAX_DIRECT_ATTEMPTS = 7;
const POLLING_PROXY_RECHECK_MS = 120_000;

// Never log the raw SocksClientError, which carries the proxy URL and credentials.
function safeProxyReason(error: Error): string {
  return error.message.match(/\b(ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN|ETIMEDOUT)\b/)?.[1]
    ?? (error.message === 'Proxy connection timed out' ? 'ETIMEDOUT' : 'connection failed');
}

// A healthy keep-alive connection can carry getUpdates indefinitely. Probe only
// while that particular direct socket is alive, without sending a second poll.
function watchPollingFallback(agent: Agent, direct: Socket, socks: buildConnector.connector) {
  const active = () => !direct.destroyed && pollingAgents.fallback === agent;
  let reported = false;
  function probe() {
    if (!active()) return;
    socks({
      hostname: TELEGRAM_API_HOST, servername: TELEGRAM_API_HOST, protocol: 'https:', port: '443',
    }, (error, socket) => {
      // With https: fetch-socks completes certificate verification before success.
      socket?.destroy();
      if (!active()) return;
      if (error) {
        if (!reported) {
          console.info('[telegram-api-fetch] SOCKS probe failed, keeping direct polling', safeProxyReason(error));
          reported = true;
        }
        timer = setTimeout(probe, POLLING_PROXY_RECHECK_MS).unref();
        return;
      }
      pollingAgents.fallback = undefined;
      console.info('[telegram-api-fetch] SOCKS probe passed, retiring direct polling connection');
      // close() drains any active response. The next poll opens a fresh tunnel.
      void agent.close().catch(() => console.warn('[telegram-api-fetch] Failed to drain polling agent'));
    });
  }
  let timer = setTimeout(probe, POLLING_PROXY_RECHECK_MS).unref();
  direct.once('close', () => clearTimeout(timer));
}

function proxyUnavailable(error: Error): boolean {
  // socks wraps the original network error and preserves its message, not its code.
  return error.message === 'Proxy connection timed out' || error.message === 'ETIMEDOUT'
    || /^connect ETIMEDOUT\b/.test(error.message)
    || /^(?:connect|getaddrinfo) (?:ECONNREFUSED|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|EAI_AGAIN)\b/.test(error.message)
    || /^Socks5 proxy rejected connection - (?:ConnectionRefused|NetworkUnreachable|HostUnreachable)$/.test(error.message);
}

function proxyAgent(
  proxy: NonNullable<ReturnType<typeof parseTelegramSocksProxyUrl>>,
  allowDirect: boolean,
  polling: boolean
): Agent {
  const socks = socksConnector({ type: 5, ...proxy }, { timeout: allowDirect ? 3_000 : 30_000 });
  const upgrade = buildConnector({ timeout: 30_000 });
  const direct = buildConnector({
    timeout: 1_000, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 500,
  });
  const agent = new Agent({
    connections: polling ? 1 : undefined,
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
          if (canFallback) return upgrade({ ...options, httpSocket: socket }, (err, secure) => {
            if (err) return callback(err, null);
            if (polling) console.info('[telegram-api-fetch] polling TLS via SOCKS');
            callback(null, secure);
          });
          if (polling) console.info('[telegram-api-fetch] polling TLS via SOCKS');
          return callback(null, socket);
        }
        const unavailable = proxyUnavailable(error);
        if (canFallback && unavailable) {
          console.warn('[telegram-api-fetch] SOCKS unavailable before send, trying direct HTTPS', safeProxyReason(error));
          // A failed dial hasn't handed the socket to HTTP. Bound retries to the
          // connect phase, well within the caller's request timeout.
          const dial = (remaining: number): void => {
            direct(options, (err, connected) => {
              if (!err) {
                if (polling) {
                  console.info('[telegram-api-fetch] polling TLS via direct fallback');
                  watchPollingFallback(agent, connected, socks);
                }
                return callback(null, connected);
              }
              const code = (err as NodeJS.ErrnoException).code;
              if (remaining && (code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT')) {
                return dial(remaining - 1);
              }
              callback(err, null);
            });
          };
          return dial(MAX_DIRECT_ATTEMPTS - 1);
        }
        // SocksClientError.options contains the proxy credentials.
        console.warn('[telegram-api-fetch] SOCKS connection failed', unavailable ? 'unreachable' : 'handshake or timeout');
        callback(new Error('Telegram SOCKS connection failed'), null);
      });
    },
  });
  return agent;
}

function getTelegramApiDispatcher(polling: boolean): Dispatcher {
  // An immediate next poll can arrive before the pool marks its last socket idle.
  // Queue it on the same connection without blocking sendMessage or other API calls.
  const agents = polling ? pollingAgents : apiAgents;
  const connections = polling ? 1 : undefined;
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
      agents.fallback ??= proxyAgent(parsed, true, polling);
      return agents.fallback;
    }
    agents.socks ??= proxyAgent(parsed, false, polling);
    return agents.socks;
  }

  agents.direct ??= new Agent({
    connections,
    connect: { timeout: 30_000 },
    autoSelectFamily: true,
  });
  return agents.direct;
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
  const url = URL.canParse(urlStr) ? new URL(urlStr) : null;
  if (url?.origin !== `https://${TELEGRAM_API_HOST}`) {
    return fetch(input, init);
  }
  try {
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    const polling = method.toUpperCase() === 'GET' && /^\/bot[^/]+\/getUpdates$/.test(url.pathname);
    // Next's tracing wrapper records the complete URL (including /bot<TOKEN>/)
    // and can drop dispatcher for Request inputs. Node bots use plain fetch.
    const send = (fetch as typeof fetch & { _nextOriginalFetch?: typeof fetch })._nextOriginalFetch ?? fetch;
    return await send(input, {
      ...init,
      redirect: 'error',
      dispatcher: getTelegramApiDispatcher(polling),
    } as RequestInit & { dispatcher: Dispatcher });
  } catch (error) {
    // Callers may log this exception. Never forward a raw URL, proxy settings or cause.
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      throw new DOMException('Telegram API request aborted', error.name);
    }
    throw new Error('Telegram API request failed');
  }
}
