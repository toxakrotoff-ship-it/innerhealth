import { after, NextResponse } from 'next/server'
import { notifyTelegramForm } from '@/lib/telegram-notify'
import { notifyMaxForm } from '@/lib/max-notify'
import { sendB2bLeadNotification } from '@/lib/email'
import { checkRateLimit, getClientIdentifier } from '@/lib/rate-limit'
import { validatePublicEmailDomain } from '@/lib/security/public-email-domain'
import { sanitizeHumanName } from '@/lib/security/input-sanitizers'
import {
  isBotTrapTriggered,
  isPlausibleHumanName,
  isPlausiblePhone,
} from '@/lib/security/public-form-abuse'
import * as b2bService from '@/services/b2b.service'
import * as userService from '@/services/user.service'
import { resolveBrandOrDefaultFromRequest } from '@/lib/brand/brand-request'
import { readWholesaleCatalog } from '@/services/wholesale.service'
import { quoteWholesaleOrder } from '@/lib/wholesale/catalog'
import { wholesaleConsentVersion } from '@/lib/wholesale/consent'
import { orderSummary } from '@/lib/wholesale/order'

const B2B_RATE_LIMIT = 3
const B2B_RATE_WINDOW_MS = 10 * 60 * 1000

const emailMax = 254
const cityMax = 120

const B2B_FORMAT_OPTIONS = [
  'Розничный магазин',
  'Интернет-магазин',
  'Клиника',
  'Специалист',
  'Другое',
] as const

export async function POST(request: Request) {
  const brandId = resolveBrandOrDefaultFromRequest(request)
  const clientId = getClientIdentifier(request)
  const rate = await checkRateLimit(clientId, 'b2b-form', B2B_RATE_LIMIT, B2B_RATE_WINDOW_MS)
  if (!rate.success) {
    return NextResponse.json(
      { error: 'Слишком много заявок. Попробуйте позже.' },
      {
        status: 429,
        headers: {
          'Retry-After': String(rate.resetIn),
          'Cache-Control': 'no-store',
        },
      }
    )
  }

  try {
    let body: Record<string, unknown>
    try {
      const parsed = await request.json()
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json({ error: 'Некорректные данные формы.' }, { status: 400 })
      }
      body = parsed
    } catch {
      return NextResponse.json({ error: 'Некорректные данные формы.' }, { status: 400 })
    }

    if (isBotTrapTriggered(body)) {
      // Actual visitors should never see success for a rejected timing signal.
      if (!body.website && typeof body.formStartedAt === 'number' && Number.isFinite(body.formStartedAt)) {
        return NextResponse.json({ error: 'Подождите несколько секунд и повторите отправку. Если ошибка повторяется, проверьте часы устройства и обновите страницу.' }, { status: 400 })
      }
      return NextResponse.json({ success: true })
    }

    if (
      (body.name != null && (typeof body.name !== 'string' || body.name.length > 120)) ||
      (body.email != null && (typeof body.email !== 'string' || body.email.length > 254)) ||
      (body.phone != null && (typeof body.phone !== 'string' || body.phone.length > 30)) ||
      (body.city != null && (typeof body.city !== 'string' || body.city.length > 120)) ||
      (body.format != null && (typeof body.format !== 'string' || body.format.length > 120))
    ) return NextResponse.json({ error: 'Проверьте тип и длину полей формы.' }, { status: 400 })

    const hasOrder = 'orderItems' in body
    if (hasOrder && body.consent !== true) {
      return NextResponse.json({ error: 'Подтвердите согласие на обработку персональных данных.' }, { status: 400 })
    }
    if (hasOrder && body.consentVersion !== wholesaleConsentVersion) {
      return NextResponse.json(
        { error: 'Текст согласия изменился. Обновите страницу и ознакомьтесь с новой версией.' },
        { status: 409 }
      )
    }
    const catalog = hasOrder && brandId === 'inner' ? await readWholesaleCatalog() : null
    const order = catalog ? quoteWholesaleOrder(body.orderItems, catalog.items) : null
    if (hasOrder && !order) {
      return NextResponse.json(
        { error: 'Проверьте состав заявки. Обновите каталог, чтобы уточнить цены и наличие.' },
        { status: 400 }
      )
    }

    const name =
      typeof body.name === 'string' ? sanitizeHumanName(body.name.trim()) : ''
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    const phone =
      typeof body.phone === 'string' ? body.phone.trim() : ''
    const city =
      typeof body.city === 'string' ? sanitizeHumanName(body.city.trim()).slice(0, cityMax) : ''
    const format =
      typeof body.format === 'string' &&
      (B2B_FORMAT_OPTIONS as readonly string[]).includes(body.format.trim())
        ? body.format.trim()
        : ''

    if (!isPlausibleHumanName(name)) {
      return NextResponse.json(
        { error: 'Укажите корректное имя.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }
    if (!email || email.length > emailMax) {
      return NextResponse.json(
        { error: 'Укажите корректный email.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }
    const emailValidation = await validatePublicEmailDomain(email)
    if (!emailValidation.valid) {
      return NextResponse.json(
        { error: emailValidation.userMessage || 'Укажите корректный email.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }
    if (!isPlausiblePhone(phone)) {
      return NextResponse.json(
        { error: 'Укажите корректный номер телефона.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }
    if (!format) {
      return NextResponse.json(
        { error: 'Укажите формат сотрудничества.' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      )
    }

    const emailRate = await checkRateLimit(email, 'b2b-form-email', 2, 60 * 60 * 1000)
    if (!emailRate.success) {
      return NextResponse.json(
        { error: 'Заявка уже отправлялась. Попробуйте позже.' },
        {
          status: 429,
          headers: {
            'Retry-After': String(emailRate.resetIn),
            'Cache-Control': 'no-store',
          },
        }
      )
    }

    const lead = { name, email, phone, format, city: city || null, ...order }
    if (catalog) {
      const saved = await b2bService.createB2bLead({
        ...lead,
        consentAcceptedAt: new Date(),
        consentVersion: wholesaleConsentVersion,
      }, brandId, catalog.version)
      if (!saved) return NextResponse.json({ error: 'Прайс изменился. Обновите каталог и проверьте заявку.' }, { status: 409 })
    } else {
      await b2bService.createB2bLead(lead, brandId)
    }
    const summary = order ? orderSummary(order.orderItems, order.orderTotal) : undefined

    const formNotifyPayload = {
      formName: order ? 'B2B — оптовая заявка' : 'B2B — заявка на оптовый прайс',
      fields: {
        Имя: name,
        'Формат сотрудничества': format,
        ...(city ? { Город: city } : {}),
        Email: email,
        Телефон: phone,
        ...(summary ? { Состав: summary.length > 2200 ? `Итого без доставки: ${order.orderTotal} ₽. Полный состав в разделе B2B.` : summary } : {}),
      },
      brandId,
    } as const
    notifyTelegramForm(formNotifyPayload)
    after(() => notifyMaxForm(formNotifyPayload))
    after(async () => {
      const adminEmails = await userService.getAdminNotificationEmails(brandId)
      await sendB2bLeadNotification(adminEmails, { name, email, phone, format, city, brandId, summary })
    })

    return NextResponse.json(order ? { success: true, orderTotal: order.orderTotal } : { success: true })
  } catch (e) {
    console.error('B2B API error:', e)
    return NextResponse.json(
      { error: 'Не удалось отправить заявку. Попробуйте позже.' },
      { status: 500 }
    )
  }
}
