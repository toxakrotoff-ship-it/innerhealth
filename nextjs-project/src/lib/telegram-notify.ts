import * as telegramService from '@/services/telegram.service';
import * as userService from '@/services/user.service';
import * as settingsService from '@/services/settings.service';
import * as reviewModerationMessageService from '@/services/review-moderation-message.service';
import type { BrandId } from '@/lib/brand/brand';
import { normalizeBrandId } from '@/lib/brand/brand';
import { formatOrderLabel } from '@/lib/order-label';
import { getOrderDeliveryTitle, getOrderDeliveryDetails, adminOrderNotificationUrl, type OrderDeliveryNotifyPayload } from '@/lib/order-delivery-notification';
import { telegramApiFetch } from '@/lib/telegram-api-fetch';

const TELEGRAM_API = 'https://api.telegram.org';

interface SendMessageOptions {
  replyMarkup?: {
    inline_keyboard: Array<Array<{ text: string; callback_data: string } | { text: string; url: string }>>;
  };
}

async function sendMessage(
  token: string | undefined,
  chatId: string,
  text: string,
  options?: SendMessageOptions
): Promise<number | null> {
  if (!token) return null;
  const url = `${TELEGRAM_API}/bot${token}/sendMessage`;
  const body: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (options?.replyMarkup) {
    body.reply_markup = options.replyMarkup;
  }
  const res = await telegramApiFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = await res.text();
    console.error('[telegram-notify] sendMessage failed:', res.status, err);
    return null;
  }
  const data = (await res.json().catch(() => null)) as
    | { ok?: boolean; result?: { message_id?: number } }
    | null;
  const messageId = data?.result?.message_id;
  return typeof messageId === 'number' ? messageId : null;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export interface OrderNotifyPayload extends OrderDeliveryNotifyPayload {
  orderId: string;
  orderNumber?: number | null;
  total: number;
  shippingCost: number;
  items: Array<{ title: string; quantity: number; price: number }>;
  shipping: {
    fullName: string;
    phone: string;
    email: string;
    address: string;
    city: string;
    zipCode: string;
    country: string;
  };
  promoCode?: string | null;
  /** Сумма скидки по промокоду (руб.), для отдельной строки в уведомлении. */
  promoDiscountAmount?: number | null;
  /** If set, partner linked to this promo will receive a separate short notification. */
  promoCodeId?: string | null;
  /** Соответствует scope настроек в админке (telegram_bot_token и т.д.). */
  brandId?: BrandId;
  deliveryMethod?: string | null;
  cdekOrderUuid?: string | null;
  cdekOrderError?: string | null;
}

export function notifyTelegramOrder(payload: OrderNotifyPayload): void {
  const settingsScope = payload.brandId ? { brandId: payload.brandId } : {};
  let adminChatIds: string[] = [];
  settingsService.getTelegramBotToken(settingsScope).then((token) => {
    if (!token) return null;
    return userService
      .getAdminTelegramChatIds(payload.brandId)
      .then((chatIds) => {
        adminChatIds = chatIds;
        return { token, chatIds };
      });
  }).then(async (result) => {
    if (!result || result.chatIds.length === 0) return;
    const { token, chatIds } = result;
    const orderLabel = escapeHtml(formatOrderLabel(payload));
    const promoDiscount =
      payload.promoDiscountAmount != null && payload.promoDiscountAmount > 0
        ? payload.promoDiscountAmount.toFixed(2)
        : null;
    const isCdek =
      payload.deliveryMethod === 'cdek_pvz' || payload.deliveryMethod === 'cdek_door';
    const deliveryTitle = getOrderDeliveryTitle(payload.deliveryMethod);
    const deliveryDetails = getOrderDeliveryDetails(payload).map(escapeHtml);
    const lines: string[] = [
      deliveryTitle ? `<b>${deliveryTitle} · заказ ${orderLabel}</b>` : '',
      '<b>Заказ оплачен</b>',
      `Заказ: ${orderLabel}`,
      '',
      '<b>Состав:</b>',
      ...payload.items.map(
        (i) =>
          `• ${escapeHtml(i.title)} — ${i.quantity} × ${i.price.toFixed(0)} ₽ = ${(i.quantity * i.price).toFixed(0)} ₽`
      ),
      '',
      `Доставка — ${payload.shippingCost.toFixed(0)} ₽`,
      `Итого: <b>${payload.total.toFixed(0)} ₽</b>`,
      payload.promoCode ? `Промокод: ${escapeHtml(payload.promoCode)}` : '',
      promoDiscount ? `Скидка по промокоду: ${promoDiscount} ₽` : '',
      '',
      deliveryTitle ? `<b>${deliveryTitle}:</b>` : '<b>Доставка:</b>',
      ...deliveryDetails,
      `ФИО: ${escapeHtml(payload.shipping.fullName)}`,
      `Телефон: ${escapeHtml(payload.shipping.phone)}`,
      `Email: ${escapeHtml(payload.shipping.email)}`,
      `Адрес: ${escapeHtml(payload.shipping.address)}`,
      `Город: ${escapeHtml(payload.shipping.city)}, ${escapeHtml(payload.shipping.zipCode)}, ${escapeHtml(payload.shipping.country)}`,
      `Открыть заказ в CRM: ${escapeHtml(adminOrderNotificationUrl(payload))}`,
    ];
    const text = lines.filter(Boolean).join('\n');
    const replyMarkup = { inline_keyboard: [
      ...(isCdek && !payload.cdekOrderUuid && !payload.cdekTrackNumber ? [[{
        text: 'Создать отгрузку в СДЭК', callback_data: `cdek_create_${payload.orderId}`.slice(0, 64),
      }]] : []),
      [{ text: 'Открыть заказ в CRM', url: adminOrderNotificationUrl(payload) }],
    ] };
    for (const chatId of chatIds) {
      await sendMessage(token, chatId, text, replyMarkup ? { replyMarkup } : undefined).catch((e) =>
        console.error('[telegram-notify] order notify error:', e)
      );
    }
    // Notify partner whose promo was used (if linked to Telegram)
    if (payload.promoCodeId) {
      telegramService
        .getPartnerTelegramUserIdByPromoCodeId(payload.promoCodeId, settingsScope)
        .then((partnerChatId) => {
          if (!partnerChatId || !token) return;
          if (adminChatIds.includes(partnerChatId)) return;
          const promoLabel = payload.promoCode ? escapeHtml(payload.promoCode) : 'промокод';
          const discountLine =
            payload.promoDiscountAmount != null && payload.promoDiscountAmount > 0
              ? `\nСкидка по промокоду: ${payload.promoDiscountAmount.toFixed(2)} ₽`
              : '';
          const partnerText =
            `💰 <b>Заказ по вашему промокоду</b>\n\n` +
            `Промокод: ${promoLabel}\n` +
            `Заказ: ${orderLabel}\n` +
            `Сумма: <b>${payload.total.toFixed(0)} ₽</b>${discountLine}`;
          return sendMessage(token, partnerChatId, partnerText).catch((e) =>
            console.error('[telegram-notify] partner order notify error:', e)
          );
        })
        .catch((e) => console.error('[telegram-notify] getPartnerTelegramUserIdByPromoCodeId:', e));
    }
  }).catch((e) => console.error('[telegram-notify] getAdminTelegramChatIds:', e));
}

export async function notifyTelegramOrderStatusForUser(payload: {
  userId: string;
  orderId: string;
  orderNumber?: number | null;
  status: 'paid' | 'canceled';
  brandId?: BrandId;
}): Promise<void> {
  const scope = payload.brandId ? { brandId: payload.brandId } : {};
  const token = await settingsService.getTelegramBotToken(scope);
  if (!token) return;
  const whitelist = await telegramService.findTelegramWhitelistByUserId(payload.userId, scope);
  if (!whitelist?.telegramUserId) return;
  const adminChatIds = await userService.getAdminTelegramChatIds(payload.brandId);
  if (adminChatIds.includes(whitelist.telegramUserId)) return;

  const statusLine = payload.status === 'paid' ? '✅ <b>Заказ оплачен</b>' : '❌ <b>Платёж отменён</b>';
  const baseUrl =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    process.env.NEXTAUTH_URL?.trim() ||
    '';
  const orderUrl = baseUrl ? `${baseUrl.replace(/\/$/, '')}/account/orders/${encodeURIComponent(payload.orderId)}` : '';
  const lines = [
    statusLine,
    `Заказ: <code>${escapeHtml(formatOrderLabel(payload))}</code>`,
    orderUrl ? `Открыть заказ: ${escapeHtml(orderUrl)}` : '',
  ].filter(Boolean);
  await sendMessage(token, whitelist.telegramUserId, lines.join('\n')).catch(() => {});
}

export async function notifyTelegramPaidOrderForAdmins(payload: OrderDeliveryNotifyPayload & {
  orderId: string;
  orderNumber?: number | null;
  deliveryMethod?: string | null;
  cdekOrderUuid?: string | null;
  cdekOrderError?: string | null;
  brandId?: BrandId;
}): Promise<void> {
  const scope = payload.brandId ? { brandId: payload.brandId } : {};
  const token = await settingsService.getTelegramBotToken(scope);
  if (!token) return;

  const chatIds = await userService.getAdminTelegramChatIds(payload.brandId);
  if (chatIds.length === 0) return;

  const isCdek = payload.deliveryMethod === 'cdek_pvz' || payload.deliveryMethod === 'cdek_door';
  const deliveryTitle = getOrderDeliveryTitle(payload.deliveryMethod);
  const orderLabel = formatOrderLabel(payload);
  const adminOrdersUrl = adminOrderNotificationUrl(payload);
  const lines = [
    deliveryTitle ? `<b>${deliveryTitle} · заказ ${escapeHtml(orderLabel)}</b>` : '',
    '✅ <b>Заказ оплачен</b>',
    `Заказ: <code>${escapeHtml(orderLabel)}</code>`,
    `Доставка: ${deliveryTitle || 'другой способ'}`,
    ...getOrderDeliveryDetails(payload).map(escapeHtml),
    `Открыть заказ в CRM: ${escapeHtml(adminOrdersUrl)}`,
  ].filter(Boolean)

  const replyMarkup = { inline_keyboard: [
    ...(isCdek && !payload.cdekOrderUuid && !payload.cdekTrackNumber ? [[{
      text: 'Создать отгрузку в СДЭК', callback_data: `cdek_create_${payload.orderId}`.slice(0, 64),
    }]] : []),
    [{ text: 'Открыть заказ в CRM', url: adminOrdersUrl }],
  ] };

  for (const chatId of chatIds) {
    await sendMessage(token, chatId, lines.join('\n'), { replyMarkup }).catch((error) =>
      console.error('[telegram-notify] paid admin notify error:', error)
    )
  }
}

export async function notifyTelegramCdekTrackForUser(payload: {
  userId: string;
  orderId: string;
  orderNumber?: number | null;
  trackNumber: string;
  brandId?: BrandId;
}): Promise<void> {
  const scope = payload.brandId ? { brandId: payload.brandId } : {};
  const token = await settingsService.getTelegramBotToken(scope);
  if (!token) return;
  const whitelist = await telegramService.findTelegramWhitelistByUserId(payload.userId, scope);
  if (!whitelist?.telegramUserId) return;
  const adminChatIds = await userService.getAdminTelegramChatIds(payload.brandId);
  if (adminChatIds.includes(whitelist.telegramUserId)) return;

  const track = payload.trackNumber.trim();
  if (!track) return;
  const trackUrl = `https://www.cdek.ru/ru/tracking?order_id=${encodeURIComponent(track)}`;
  const baseUrl =
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    process.env.NEXTAUTH_URL?.trim() ||
    '';
  const orderUrl = baseUrl ? `${baseUrl.replace(/\/$/, '')}/account/orders/${encodeURIComponent(payload.orderId)}` : '';
  const lines = [
    '📦 <b>CDEK: трек-номер сформирован</b>',
    `Заказ: <code>${escapeHtml(formatOrderLabel(payload))}</code>`,
    `Трек: <code>${escapeHtml(track)}</code>`,
    `Отследить: ${escapeHtml(trackUrl)}`,
    orderUrl ? `Открыть заказ: ${escapeHtml(orderUrl)}` : '',
  ].filter(Boolean);
  await sendMessage(token, whitelist.telegramUserId, lines.join('\n')).catch(() => {});
}

export interface FormNotifyPayload {
  formName: string;
  fields: Record<string, string>;
  brandId?: BrandId;
}

export function notifyTelegramForm(payload: FormNotifyPayload): void {
  const scope = payload.brandId ? { brandId: payload.brandId } : {};
  settingsService.getTelegramBotToken(scope).then((token) => {
    if (!token) return;
    return userService.getAdminTelegramChatIds(payload.brandId).then(async (chatIds) => {
      if (chatIds.length === 0) return;
      const lines: string[] = [
        '<b>Новая заявка с сайта</b>',
        `Форма: ${escapeHtml(payload.formName)}`,
        '',
        ...Object.entries(payload.fields).map(
          ([key, value]) => `${escapeHtml(key)}: ${escapeHtml(value || '—')}`
        ),
      ];
      const text = lines.join('\n');
      for (const chatId of chatIds) {
        await sendMessage(token, chatId, text).catch((e) =>
          console.error('[telegram-notify] form notify error:', e)
        );
      }
    });
  }).catch((e) => console.error('[telegram-notify] getAdminTelegramChatIds:', e));
}

export interface ConnectionNotifyPayload {
  userId: string;
  telegramUserId: string;
  brandId?: BrandId;
}

export interface ReviewNotifyPayload {
  reviewId: string;
  authorName: string;
  text: string;
  brandId?: BrandId;
}

/** Уведомление в Telegram о новом отзыве с кнопками «Разместить» / «Отклонить». Только для чатов из вайтлиста. */
export function notifyTelegramNewReview(payload: ReviewNotifyPayload): void {
  const { reviewId, authorName, text, brandId } = payload;
  const settingsScope = brandId ? { brandId } : {};
  settingsService.getTelegramBotToken(settingsScope).then((token) => {
    if (!token) return;
    return userService.getAdminTelegramChatIds(brandId).then(async (chatIds) => {
      if (chatIds.length === 0) return;
      const textPreview = text.length > 300 ? text.slice(0, 297) + '…' : text;
      const lines: string[] = [
        '📝 <b>Новый отзыв (на модерации)</b>',
        `Автор: ${escapeHtml(authorName)}`,
        '',
        escapeHtml(textPreview),
      ];
      const messageText = lines.join('\n');
      const callbackDataPrefix = 'review_';
      const approveData = callbackDataPrefix + 'approve_' + reviewId;
      const rejectData = callbackDataPrefix + 'reject_' + reviewId;
      if (approveData.length > 64 || rejectData.length > 64) {
        console.error('[telegram-notify] review id too long for callback_data');
      }
      const replyMarkup = {
        inline_keyboard: [
          [
            { text: '✅ Разместить', callback_data: approveData.slice(0, 64) },
            { text: '❌ Отклонить', callback_data: rejectData.slice(0, 64) },
          ],
        ],
      };
      for (const chatId of chatIds) {
        const messageId = await sendMessage(token, chatId, messageText, { replyMarkup }).catch((e) =>
          console.error('[telegram-notify] review notify error:', e)
        );
        if (messageId) {
          await reviewModerationMessageService
            .upsertReviewModerationMessage({
              reviewId,
              channel: 'TELEGRAM',
              recipientId: chatId,
              messageId: String(messageId),
            })
            .catch((error) => {
              console.error('[telegram-notify] failed to store moderation message id', {
                channel: 'TELEGRAM',
                reviewId,
                recipientId: chatId,
                messageId,
                error: error instanceof Error ? error.message : String(error),
              });
            });
        }
      }
    });
  }).catch((e) => console.error('[telegram-notify] getAdminTelegramChatIds:', e));
}

export interface PaymentErrorNotifyPayload {
  orderId: string;
  /** Сумма заказа в рублях (опционально, например для webhook неизвестна). */
  total?: number;
  errorMessage: string;
  /** Контекст: создание платежа при оформлении заказа, верификация в webhook или фоновая проверка кроном. */
  context: 'create' | 'webhook' | 'cron-poll' | 'reconciliation';
  brandId?: BrandId;
}

/** Алерт в Telegram при ошибке ЮKassa (нет связи с платёжной системой, ошибка API и т.д.). */
export function notifyTelegramPaymentError(payload: PaymentErrorNotifyPayload): void {
  const { orderId, total, errorMessage, context, brandId } = payload;
  const settingsScope = brandId ? { brandId } : {};
  settingsService.getTelegramBotToken(settingsScope).then((token) => {
    if (!token) return;
    return userService.getAdminTelegramChatIds(brandId);
  }).then(async (chatIds) => {
    if (!chatIds || chatIds.length === 0) return;
    const contextLabel =
      context === 'create'
        ? 'создание платежа'
        : context === 'webhook'
          ? 'верификация в webhook'
          : 'фоновая проверка (крон)';
    const totalStr =
      total !== undefined && total !== null
        ? `Сумма: ${total.toFixed(0)} ₽. `
        : '';
    const lines: string[] = [
      context === 'reconciliation' ? '⚠️ <b>Оплата получена — требуется сверка заказа</b>' : '⚠️ <b>Ошибка ЮKassa</b>',
      context === 'reconciliation' ? 'Оплата подтверждена, автоматическая отгрузка остановлена.' : `Не удалось связаться с платёжной системой (${escapeHtml(contextLabel)}).`,
      '',
      `Заказ: ${escapeHtml(orderId)}. ${totalStr}Ошибка: ${escapeHtml(errorMessage.slice(0, 300))}`,
    ];
    const text = lines.join('\n');
    return settingsService.getTelegramBotToken(settingsScope).then((token) => {
      if (!token) return;
      for (const chatId of chatIds) {
        sendMessage(token, chatId, text).catch((e) =>
          console.error('[telegram-notify] payment error notify:', e)
        );
      }
    });
  }).catch((e) => console.error('[telegram-notify] payment error getAdminTelegramChatIds:', e));
}

export interface InfraAlertNotifyPayload {
  kind: 'disk' | 'memory' | 'cpu' | 'container' | 'custom';
  severity: 'info' | 'warn' | 'critical';
  message: string;
}

/** Тех. алерт (VPS/инфраструктура). Доставка только тех-админам (opt-in + привязанный Telegram). */
export async function notifyTelegramInfraAlert(payload: InfraAlertNotifyPayload): Promise<void> {
  const token = await settingsService.getTelegramBotToken();
  if (!token) return;

  const chatIds = await userService.getInfraAlertTelegramChatIds();
  if (chatIds.length === 0) return;

  const severityLabel =
    payload.severity === 'critical' ? 'CRITICAL' : payload.severity === 'warn' ? 'WARN' : 'INFO';
  const lines: string[] = [
    `🛠️ <b>Infra alert</b>`,
    `Severity: <b>${escapeHtml(severityLabel)}</b>`,
    `Kind: <code>${escapeHtml(payload.kind)}</code>`,
    '',
    escapeHtml(payload.message),
  ];
  const text = lines.join('\n');

  for (const chatId of chatIds) {
    await sendMessage(token, chatId, text).catch((e) =>
      console.error('[telegram-notify] infra alert notify error:', e)
    );
  }
}

/** Уведомление в Telegram о том, что пользователь привязал аккаунт (подключился к уведомлениям). */
export function notifyTelegramConnection(payload: ConnectionNotifyPayload): void {
  const { userId, telegramUserId, brandId } = payload;
  const scope = brandId ? { brandId } : {};
  settingsService.getTelegramBotToken(scope).then((token) => {
    if (!token) return null;
    return userService.getAdminTelegramChatIds(brandId).then((chatIds) =>
      userService.findUserProfile(userId).then((user) => ({ token, chatIds, user }))
    );
  }).then(async (result) => {
    if (!result || result.chatIds.length === 0) return;
    const { token, chatIds, user } = result;
    const label = user
      ? [user.name, user.lastName].filter(Boolean).join(' ') || user.email
      : userId;
    const text =
      '🔗 <b>Подключение Telegram</b>\n\n' +
      `Пользователь ${escapeHtml(label)} привязал уведомления (Telegram ID: <code>${escapeHtml(telegramUserId)}</code>).`;
    for (const chatId of chatIds) {
      await sendMessage(token, chatId, text).catch((e) =>
        console.error('[telegram-notify] connection notify error:', e)
      );
    }
  }).catch((e) => console.error('[telegram-notify] connection notify:', e));
}

/**
 * Sends password reset link to all Telegram accounts linked to the user (any brand).
 * @returns true if at least one message was delivered.
 */
export async function notifyTelegramPasswordResetForUser(payload: {
  userId: string
  resetLink: string
  expiresInMinutes: number
}): Promise<boolean> {
  const links = await telegramService.findTelegramWhitelistEntriesByUserId(payload.userId)
  if (links.length === 0) return false

  let delivered = false
  const seenChatIds = new Set<string>()

  for (const link of links) {
    const chatId = link.telegramUserId.trim()
    if (!chatId || seenChatIds.has(chatId)) continue
    seenChatIds.add(chatId)

    const brandId = normalizeBrandId(link.brand) ?? 'inner'
    const token = await settingsService.getTelegramBotToken({ brandId })
    if (!token) continue

    const text = [
      '🔑 <b>Сброс пароля</b>',
      '',
      'Вы запросили сброс пароля на сайте Inner Health.',
      `Ссылка действует ${payload.expiresInMinutes} минут:`,
      escapeHtml(payload.resetLink),
      '',
      'Если вы не запрашивали сброс — просто проигнорируйте это сообщение.',
    ].join('\n')

    const messageId = await sendMessage(token, chatId, text).catch((error) => {
      console.error('[telegram-notify] password reset notify error:', error)
      return null
    })
    if (messageId != null) delivered = true
  }

  return delivered
}

/** Only administrators linked to the Inner storefront. */
export async function sendPackingTelegram(text: string) {
  const token = await settingsService.getTelegramBotToken({ brandId: 'inner' })
  if (!token) return 0
  const ids = await userService.getAdminTelegramChatIds('inner')
  let sent = 0
  for (const id of ids) if (await sendMessage(token, id, escapeHtml(text)).catch(() => null)) sent++
  return sent
}
