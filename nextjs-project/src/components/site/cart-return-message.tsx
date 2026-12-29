'use client'

import { usePaymentReturn } from '@/components/analytics/metrika-purchase-tracker'
import { PaymentRedirectRecovery } from '@/components/site/payment-redirect-recovery'
import { TipTapDocRenderer } from '@/components/site/tiptap-doc-renderer'

export function CartReturnMessage({
  brandId,
  payment,
  receipt,
  paymentSuccessMessage,
}: {
  brandId: string
  payment?: string
  receipt?: string
  paymentSuccessMessage?: unknown
}) {
  const result = usePaymentReturn(brandId, payment, receipt)
  if (result?.status === 'paid') {
    return (
      <div className="mb-6 rounded-2xl border border-green-200 bg-green-50 p-4 text-center">
        <p className="font-medium text-green-800">Оплата прошла успешно</p>
        <TipTapDocRenderer
          raw={paymentSuccessMessage}
          className="mt-3 text-sm text-green-700 [&_a]:font-medium [&_a]:underline [&_a]:underline-offset-2 [&_p]:my-0 [&_p+*]:mt-1"
        />
      </div>
    )
  }

  if (result?.status === 'canceled') {
    return (
      <div className="mb-6 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-center">
        <p className="font-medium text-amber-800">Оплата отменена</p>
        <p className="mt-1 text-sm text-amber-700">
          Вы можете оформить заказ снова или вернуться в каталог.
        </p>
      </div>
    )
  }

  if (brandId !== 'inner') return null
  if (!payment) return <PaymentRedirectRecovery brandId={brandId} />
  return result?.status === 'pending' && result.orderId
    ? <PaymentRedirectRecovery brandId={brandId} orderId={result.orderId} />
    : null
}
