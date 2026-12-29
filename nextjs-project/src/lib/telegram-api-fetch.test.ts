import { Socket } from 'node:net';
import type { buildConnector } from 'undici';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';

import { parseTelegramSocksProxyUrl, telegramApiFetch } from '@/lib/telegram-api-fetch';

const { socks, direct, upgrade, configureSocks, configureDirect } = vi.hoisted(() => ({
  socks: vi.fn<buildConnector.connector>(),
  direct: vi.fn<buildConnector.connector>(),
  upgrade: vi.fn<buildConnector.connector>(),
  configureSocks: vi.fn(),
  configureDirect: vi.fn(),
}));

vi.mock('fetch-socks', () => ({ socksConnector: configureSocks.mockReturnValue(socks) }));
vi.mock('undici', () => ({
  Agent: class {
    constructor(readonly options: { connect: buildConnector.connector }) {}
  },
  buildConnector: (opts: { autoSelectFamily?: boolean }) => {
    if (!opts.autoSelectFamily) return upgrade;
    configureDirect(opts);
    return direct;
  },
}));

describe('parseTelegramSocksProxyUrl', () => {
  it('parses https://t.me/socks? (share link)', () => {
    expect(
      parseTelegramSocksProxyUrl(
        'https://t.me/socks?server=example.test&port=1080&user=myuser&pass=mypass'
      )
    ).toEqual({
      host: 'example.test',
      port: 1080,
      userId: 'myuser',
      password: 'mypass',
    });
  });

  it('parses tg://socks?...', () => {
    expect(
      parseTelegramSocksProxyUrl('tg://socks?server=10.0.0.1&port=9050&user=u&pass=p')
    ).toEqual({
      host: '10.0.0.1',
      port: 9050,
      userId: 'u',
      password: 'p',
    });
  });

  it('parses socks5://', () => {
    expect(parseTelegramSocksProxyUrl('socks5://127.0.0.1:1080')).toEqual({
      host: '127.0.0.1',
      port: 1080,
    });
  });
});

describe('Telegram transport', () => {
  const url = 'https://api.telegram.org/botFAKE_TOKEN/sendMessage';
  const post = { method: 'POST', body: '{}' };
  const request = vi.fn<typeof fetch>();
  const options = { hostname: 'api.telegram.org', protocol: 'https:', port: '443' };
  const respond = vi.fn(() => new Response('ok'));

  beforeEach(() => {
    vi.stubEnv('TELEGRAM_SOCKS_PROXY_URL', 'socks5://user:fake_password@example.test:1080');
    vi.stubEnv('TELEGRAM_SOCKS_DIRECT_FALLBACK', '1');
    vi.stubGlobal('fetch', request);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    socks.mockImplementation((_opts, done) => done(new Error('connect ECONNREFUSED 192.0.2.1:1080'), null));
    direct.mockImplementation((_opts, done) => done(null, new Socket()));
    upgrade.mockImplementation((opts, done) => done(null, opts.httpSocket!));
    request.mockImplementation((_url, init) => new Promise((resolve, reject) => {
      const agent = (init as { dispatcher: { options: { connect: buildConnector.connector } } }).dispatcher;
      agent.options.connect(options, (error, socket) => {
        if (error) return reject(error);
        socket.destroy();
        resolve(respond());
      });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('keeps proxy-only routing without explicit opt-in', async () => {
    vi.stubEnv('TELEGRAM_SOCKS_DIRECT_FALLBACK', undefined);
    await expect(telegramApiFetch(url, post)).rejects.toThrow('Telegram API request failed');
    expect(direct).not.toHaveBeenCalled();
    expect(respond).not.toHaveBeenCalled();
  });

  it('keeps the default direct agent when no proxy is configured', async () => {
    vi.stubEnv('TELEGRAM_SOCKS_PROXY_URL', undefined);
    vi.stubEnv('TELEGRAM_PROXY_SOCKS_URL', undefined);
    request.mockResolvedValueOnce(new Response('ok'));
    await telegramApiFetch(url, post);
    expect(request).toHaveBeenCalledWith(url, expect.objectContaining({
      dispatcher: expect.objectContaining({ options: expect.objectContaining({ autoSelectFamily: true }) }),
    }));
    expect(socks).not.toHaveBeenCalled();
  });

  it.each(['direct', 'socks', 'fallback'])('isolates sequential long polling from other requests (%s)', async mode => {
    if (mode === 'direct') {
      vi.stubEnv('TELEGRAM_SOCKS_PROXY_URL', undefined);
      vi.stubEnv('TELEGRAM_PROXY_SOCKS_URL', undefined);
    }
    vi.stubEnv('TELEGRAM_SOCKS_DIRECT_FALLBACK', mode === 'fallback' ? '1' : '0');
    request.mockImplementation(async () => new Response('ok'));
    const polling = url.replace('sendMessage', 'getUpdates');
    await telegramApiFetch(polling + '?offset=0&timeout=30');
    await telegramApiFetch(new Request(polling + '?offset=23&timeout=30'));
    await telegramApiFetch(url, post);
    await telegramApiFetch(url.replace('sendMessage', 'getMe'));
    await telegramApiFetch(polling, post);
    const [first, next, send, me, otherPost] = request.mock.calls.map(([, init]) =>
      (init as { dispatcher: { options: { connections?: number } } }).dispatcher
    );
    expect(first).toBe(next);
    expect(first.options.connections).toBe(1);
    expect(send).not.toBe(first);
    expect(send.options.connections).toBeUndefined();
    expect(me).toBe(send);
    expect(otherPost).toBe(send);
  });

  it('fails closed without logging malformed proxy credentials', async () => {
    vi.stubEnv('TELEGRAM_SOCKS_PROXY_URL', 'socks5://user:fake_password@example.test:bad_port');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(telegramApiFetch(url, post)).rejects.toThrow('Telegram API request failed');
    expect(request).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledExactlyOnceWith('[telegram-api-fetch] Invalid SOCKS proxy configuration');
  });

  it('preserves the proxy path when it works', async () => {
    socks.mockImplementationOnce((_opts, done) => done(null, new Socket()));
    await telegramApiFetch(url, post);
    expect(socks).toHaveBeenCalledOnce();
    expect(upgrade).toHaveBeenCalledExactlyOnceWith({ ...options, httpSocket: expect.any(Socket) }, expect.any(Function));
    expect(direct).not.toHaveBeenCalled();
    expect(respond).toHaveBeenCalledOnce();
  });

  it.each(['node', 'next'])('opens direct TLS before sending exactly once (%s)', async runtime => {
    const traced = Object.assign(vi.fn(), { _nextOriginalFetch: request });
    if (runtime === 'next') vi.stubGlobal('fetch', traced);
    await telegramApiFetch(url, post);
    expect(traced).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledExactlyOnceWith(url, expect.objectContaining({ ...post, redirect: 'error' }));
    expect(socks).toHaveBeenCalledOnce();
    expect(direct).toHaveBeenCalledExactlyOnceWith(options, expect.any(Function));
    expect(respond).toHaveBeenCalledOnce();
    expect(console.warn).toHaveBeenCalledExactlyOnceWith('[telegram-api-fetch] SOCKS unavailable before send, trying direct HTTPS');
  });

  it.each([['0', 30_000], ['1', 3_000]] as const)('uses the correct SOCKS timeout with opt-in %s', async (flag, timeout) => {
    vi.resetModules();
    vi.stubEnv('TELEGRAM_SOCKS_DIRECT_FALLBACK', flag);
    const transport = await import('@/lib/telegram-api-fetch');
    socks.mockImplementationOnce((_opts, done) => done(new Error('Proxy connection timed out'), null));
    const sent = transport.telegramApiFetch(url, post);
    if (flag === '1') await sent;
    else await expect(sent).rejects.toThrow('Telegram API request failed');
    expect(configureSocks).toHaveBeenCalledExactlyOnceWith(expect.anything(), { timeout });
    if (flag === '1') {
      expect(configureDirect).toHaveBeenCalledExactlyOnceWith({
        timeout: 1_000, autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 500,
      });
    }
    expect(direct).toHaveBeenCalledTimes(Number(flag));
    expect(request).toHaveBeenCalledOnce();
  });

  it.each(['Proxy connection timed out', 'connect ETIMEDOUT 192.0.2.1:1080', 'ETIMEDOUT'])(
    'switches only on a SOCKS connection timeout before the first send (%s)', async message => {
      socks.mockImplementationOnce((_opts, done) => done(new Error(message), null));
      await telegramApiFetch(url, post);
      expect(direct).toHaveBeenCalledOnce();
      expect(request).toHaveBeenCalledOnce();
      expect(respond).toHaveBeenCalledOnce();
    }
  );

  it('does not switch on a TLS timeout after SOCKS connected', async () => {
    socks.mockImplementationOnce((_opts, done) => done(null, new Socket()));
    upgrade.mockImplementationOnce((_opts, done) => done(new Error('ETIMEDOUT'), null));
    await expect(telegramApiFetch(url, post)).rejects.toThrow('Telegram API request failed');
    expect(direct).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledOnce();
  });

  it.each(['read ETIMEDOUT', 'Socks5 Authentication failed', 'certificate expired'])(
    'never bypasses the proxy for %s', async message => {
      socks.mockImplementationOnce((_opts, done) => done(new Error(message), null));
      await expect(telegramApiFetch(url, post)).rejects.toThrow('Telegram API request failed');
      expect(direct).not.toHaveBeenCalled();
      expect(request).toHaveBeenCalledOnce();
    }
  );

  it.each(['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'])('can connect on the seventh attempt after %s', async code => {
    const error = Object.assign(new Error('connect timeout'), { code });
    for (let attempt = 0; attempt < 6; attempt++) {
      direct.mockImplementationOnce((_opts, done) => done(error, null));
    }
    await telegramApiFetch(url, post);
    expect(direct).toHaveBeenCalledTimes(7);
    expect(request).toHaveBeenCalledOnce();
    expect(respond).toHaveBeenCalledOnce();
  });

  it('bounds connection attempts and leaves an unavailable server without a POST', async () => {
    const error = Object.assign(new Error('connect timeout'), { code: 'UND_ERR_CONNECT_TIMEOUT' });
    direct.mockImplementation((_opts, done) => done(error, null));
    await expect(telegramApiFetch(url, post)).rejects.toThrow('Telegram API request failed');
    expect(direct).toHaveBeenCalledTimes(7);
    expect(request).toHaveBeenCalledOnce();
    expect(respond).not.toHaveBeenCalled();
  });

  it.each(['ECONNRESET', 'CERT_HAS_EXPIRED', 'UND_ERR_SOCKET'])('does not retry a direct %s failure', async code => {
    const error = Object.assign(new Error('connection failed'), { code });
    direct.mockImplementationOnce((_opts, done) => done(error, null));
    await expect(telegramApiFetch(url, post)).rejects.toThrow('Telegram API request failed');
    expect(direct).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledOnce();
    expect(respond).not.toHaveBeenCalled();
  });

  it('does not replay a failed direct attempt or expose sensitive errors', async () => {
    direct.mockImplementationOnce((_opts, done) => done(new Error(url), null));
    await expect(telegramApiFetch(url, post)).rejects.toMatchObject({ message: 'Telegram API request failed' });
    expect(request).toHaveBeenCalledOnce();
    expect(direct).toHaveBeenCalledOnce();
  });

  it.each(['TimeoutError', 'AbortError', 'TypeError'])('does not retry ambiguous POST failures (%s)', async name => {
    request.mockRejectedValueOnce(new DOMException(url, name));
    await expect(telegramApiFetch(url, post)).rejects.toThrow(/^Telegram API request (failed|aborted)$/);
    expect(request).toHaveBeenCalledOnce();
    expect(direct).not.toHaveBeenCalled();
  });

  it('never retries HTTP errors', async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 502 }));
    expect((await telegramApiFetch(url, post)).status).toBe(502);
    expect(request).toHaveBeenCalledOnce();
    expect(direct).not.toHaveBeenCalled();
  });

  it('leaves internal bot callbacks alone, including queries containing the Telegram hostname', async () => {
    const target = 'https://app.example.test/confirm?origin=api.telegram.org';
    request.mockResolvedValueOnce(new Response('ok'));
    await telegramApiFetch(target, post);
    expect(request).toHaveBeenCalledExactlyOnceWith(target, post);
  });
});
