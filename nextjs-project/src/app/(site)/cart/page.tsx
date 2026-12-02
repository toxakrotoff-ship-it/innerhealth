import type { Metadata } from 'next'
import { CartPageContent } from '@/components/site/cart-page-content'
import { CheckoutTrustStrip } from '@/components/site/checkout-trust-strip'
import { CartReturnMessage } from '@/components/site/cart-return-message'
import { PaymentRedirectRecovery } from '@/components/site/payment-redirect-recovery'
import { RecentlyViewedProducts } from '@/components/site/recently-viewed-products'
import { AdaptiveContainer } from '@/components/ui/adaptive-container'
import { Heading1 } from '@/components/ui/responsive-text'
import { ScalableSpacing } from '@/components/ui/scalable-spacing'
import { MetrikaPurchaseTracker } from '@/components/analytics/metrika-purchase-tracker'
import { getServerBrandContext } from '@/lib/brand/brand-server'
import { isSprintPowerBrand } from '@/lib/brand/brand-scope'
import { getResolvedBlock, getResolvedBlocksForPage } from '@/services/content-block.service'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'

interface CartPageProps {
  searchParams: Promise<{ payment?: string }>
}

export const metadata: Metadata = {
  title: 'Корзина',
  robots: { index: false, follow: true },
}

/** Payment return from YooKassa is read from searchParams on the server and passed to CartReturnMessage (RSC). */
export default async function CartPage({ searchParams }: CartPageProps) {
  const { brandId, siteTitle } = await getServerBrandContext()
  const isSprintTheme = isSprintPowerBrand(brandId)
  const session = await getServerSession(authOptions)
  const { payment } = await searchParams
  const contactBlocks = await getResolvedBlocksForPage('contacts', brandId)
  const paymentSuccessMessageBlock = await getResolvedBlock(
    'cart',
    'cart.paymentSuccessMessage',
    brandId
  )
  const contactsAddress = contactBlocks.find((block) => block.key === 'contacts.address')?.text?.trim()
  const pickupAddress = contactsAddress
    ? /москва/iu.test(contactsAddress) ? contactsAddress : `г. Москва, ${contactsAddress}`
    : `г. Москва, набережная Новикова-Прибоя, 6 к4, 2-й этаж, офис ${siteTitle}`
  const isStaffRole = session?.user?.role === 'ADMIN' || session?.user?.role === 'WRITER'
  const canUseSavedAddresses =
    Boolean(session?.user) &&
    (session?.user?.role === 'USER' || isStaffRole) &&
    (isStaffRole || Boolean(session?.user?.isEmailVerified))
  return (
    <section className={isSprintTheme ? 'bg-[#060A14] py-10' : ''}>
      <AdaptiveContainer maxWidth="default" className={isSprintTheme ? 'py-0 text-slate-100' : 'py-10'}>
      <Heading1 className={isSprintTheme ? 'mb-6 text-slate-100' : 'mb-6'}>Корзина</Heading1>
      <CheckoutTrustStrip isSprintTheme={isSprintTheme} />
      {brandId === 'inner' ? <MetrikaPurchaseTracker payment={payment} /> : null}
      <CartReturnMessage payment={payment} paymentSuccessMessage={paymentSuccessMessageBlock?.richJson ?? null} />
      {brandId === 'inner' ? <PaymentRedirectRecovery payment={payment} brandId={brandId} /> : null}
      <ScalableSpacing size="lg" />
      <CartPageContent
        isSprintTheme={isSprintTheme}
        brandId={brandId}
        pickupAddress={pickupAddress}
        canUseSavedAddresses={canUseSavedAddresses}
      />
      <ScalableSpacing size="lg" />
      <RecentlyViewedProducts title="Вы недавно смотрели" isSprintTheme={isSprintTheme} />
    </AdaptiveContainer>
    </section>
  )
}
