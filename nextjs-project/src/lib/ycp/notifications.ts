import 'server-only'
import nodemailer from 'nodemailer'
import { after } from 'next/server'
import type { BrandId } from '@/lib/brand/brand'
import { getBrandSiteConfig } from '@/lib/brand/site-branding'
import { adminOrderNotificationUrl } from '@/lib/order-delivery-notification'
import { sendCustomerOrderConfirmation } from '@/lib/email'
import { findOrderForPaidEmail } from '@/services/order.service'
import { getAdminNotificationEmails } from '@/services/user.service'

/** COD must reach staff immediately, without falsely sending the existing paid-order template. */
export function scheduleNotifyYcpOnDeliveryOrder(orderId: string, brandId: BrandId): void {
  after(async () => {
    try {
      const order = await findOrderForPaidEmail(orderId)
      if (!order?.shippingInfo) return
      const brand = getBrandSiteConfig(brandId)
      const shipping = order.shippingInfo
      const items = order.items.map(item => ({ title: item.product.title, quantity: item.quantity, price: item.price }))
      const recipients = await getAdminNotificationEmails(brandId)
      const payload = {
        orderId, orderNumber: order.orderNumber, total: order.total,
        shippingCost: order.deliverySum ?? 0, items, shipping,
        deliveryMethod: shipping.deliveryMethod, brandId,
      }
      const tasks: Promise<unknown>[] = [sendCustomerOrderConfirmation(shipping.email, shipping.fullName, payload)]
      if (process.env.SMTP_HOST && recipients.length) {
        const transport = nodemailer.createTransport({
          host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT ?? 587), secure: process.env.SMTP_SECURE === 'true',
          auth: process.env.SMTP_USER && process.env.SMTP_PASS ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
          tls: { rejectUnauthorized: true, servername: process.env.SMTP_SERVERNAME ?? process.env.SMTP_HOST },
          connectionTimeout: 15000, greetingTimeout: 15000,
        })
        tasks.push(transport.sendMail({
          from: process.env.SMTP_FROM ?? process.env.SMTP_USER ?? brand.contact.email,
          to: recipients,
          subject: `Яндекс: заказ №${order.orderNumber} — оплата при получении — ${brand.title}`,
          text: [
            `Новый заказ №${order.orderNumber} из Яндекса. Оплата при получении.`,
            ...items.map(item => `${item.title}: ${item.quantity} × ${item.price.toFixed(2)} ₽`),
            `Итого: ${order.total.toFixed(2)} ₽`,
            `Покупатель: ${shipping.fullName}, ${shipping.phone}, ${shipping.email}`,
            `Доставка: ${shipping.city}, ${shipping.address}`,
            `Открыть заказ: ${adminOrderNotificationUrl(payload)}`,
            'Доставкой управляет Яндекс. Отправление и этикетку проверяйте в кабинете YCP.',
          ].join('\n'),
        }))
      }
      const results = await Promise.allSettled(tasks)
      if (results.some(result => result.status === 'rejected' || (result.status === 'fulfilled' && result.value && typeof result.value === 'object' && 'ok' in result.value && result.value.ok === false))) {
        console.error('[ycp] one or more order notifications were not delivered', { orderId, brandId })
      }
    } catch {
      console.error('[ycp] order notification failed', { orderId, brandId })
    }
  })
}
