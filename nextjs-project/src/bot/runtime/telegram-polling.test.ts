import { describe, expect, it } from 'vitest';
import { readTelegramUpdates } from './telegram-polling';

describe('Telegram getUpdates', () => {
  it.each([401, 409, 502])('rejects HTTP %i even with a success body', async status => {
    const response = Response.json({ ok: true, result: [] }, { status });
    await expect(readTelegramUpdates(response)).rejects.toMatchObject({ status });
  });

  it('only exposes the numeric API error code', async () => {
    const response = Response.json({ ok: false, error_code: 409, description: 'private data' });
    await expect(readTelegramUpdates(response)).rejects.toMatchObject({
      status: 409, message: 'Telegram polling failed',
    });
  });

  it.each([null, { ok: false, error_code: 'private' }, { result: [] }, { ok: true },
    { ok: true, result: {} }, { ok: true, result: [{ update_id: 'invalid' }] }])(
    'rejects malformed API responses %#', async body => {
      await expect(readTelegramUpdates(Response.json(body))).rejects.toMatchObject({ status: 0 });
    }
  );

  it('rejects non-JSON replies', async () => {
    await expect(readTelegramUpdates(new Response('bad reply'))).rejects.toMatchObject({ status: 0 });
  });

  it('accepts successful empty polls and valid updates', async () => {
    for (const result of [[], [{ update_id: 3 }]]) {
      await expect(readTelegramUpdates(Response.json({ ok: true, result }))).resolves.toEqual(result);
    }
  });
});
