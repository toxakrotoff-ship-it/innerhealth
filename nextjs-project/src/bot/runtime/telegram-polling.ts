export type TelegramUpdate = {
  update_id: number;
  message?: { from?: { id: number }; text?: string; chat?: { id: number } };
  callback_query?: {
    id: string;
    from?: { id: number };
    data?: string;
    message?: { chat?: { id: number }; message_id?: number; text?: string };
  };
};

export class TelegramPollError extends Error {
  constructor(readonly status: number) {
    super('Telegram polling failed');
  }
}

export async function readTelegramUpdates(response: Response): Promise<TelegramUpdate[]> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new TelegramPollError(response.status);
  }
  const data = await response.json().catch(() => null);
  if (data?.ok !== true || !Array.isArray(data.result) ||
      !data.result.every((item: unknown) => item && typeof item === 'object' &&
        'update_id' in item && typeof item.update_id === 'number' &&
        Number.isSafeInteger(item.update_id) && item.update_id >= 0)) {
    const code = data?.error_code;
    throw new TelegramPollError(Number.isInteger(code) && code >= 400 && code <= 599 ? code : 0);
  }
  return data.result.slice(0, 50);
}
