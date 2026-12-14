import Link from 'next/link'
import Image from 'next/image'
import { cookies } from 'next/headers'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { HeaderCartButton } from './header-cart-button'
import { HeaderNavMobile } from './header-nav-mobile'
import { HeaderProfileMenu } from './header-profile-menu'
import { HeaderContactMenu } from './header-contact-menu'
import { AdaptiveNav } from './adaptive-nav'
import { ClearInvalidSession } from './clear-invalid-session'
import { getBrandSiteConfig } from '@/lib/brand/site-branding'
import type { BrandId } from '@/lib/brand/brand'

/**
 * Заголовок сайта с адаптивной поддержкой экранов до 5K+ (5120px).
 * 
 * Использует систему токенов для адаптивного масштабирования:
 * - Контейнер с адаптивной шириной
 * - Адаптивные отступы и промежутки
 * - Масштабирование типографики
 */
export async function SiteHeader({ brandId }: { brandId: BrandId }) {
  const adminHref = `/${process.env.ADMIN_SECRET_PATH || 'admin'}/${brandId}`
  const siteConfig = getBrandSiteConfig(brandId)
  const isSprintTheme = brandId === 'sprint-power'
  const { contact } = siteConfig
  let session = null
  let hasInvalidSession = false

  // Чтобы не тратить CPU на `getServerSession` при каждом заходе (особенно для анонимных),
  // сначала проверим наличие cookies NextAuth.
  let hasSessionCookie = false
  try {
    const cookieStore = await cookies()
    hasSessionCookie =
      Boolean(cookieStore.get('next-auth.session-token')) ||
      Boolean(cookieStore.get('__Secure-next-auth.session-token'))
  } catch {
    // Ignore cookie read errors
  }

  if (hasSessionCookie) {
    try {
      session = await getServerSession(authOptions)
    } catch (error) {
      // Ошибка декодирования JWT — токен зашифрован другим ключом
      if (process.env.NODE_ENV === 'development') {
        console.error(
          '[SiteHeader] Failed to decode session token:',
          error instanceof Error ? error.message : String(error),
        )
      }
      hasInvalidSession = true
    }
  }
  
  // Если сессия null, проверяем наличие cookies NextAuth
  // Если cookies есть - они повреждены и должны быть очищены через API
  if (!session && hasSessionCookie) hasInvalidSession = true
  
  const isAuthenticated = Boolean(session?.user?.id)
  const showPacking = !isSprintTheme && (session?.user?.role === 'ADMIN' || session?.user?.role === 'PACKER' ||
    (session?.user?.role === 'WRITER' && session.user.canPack === true))

  return (
    <>
    {/* Клиентский компонент для очистки поврежденных cookies */}
    <ClearInvalidSession hasInvalidSession={hasInvalidSession} />
    <header
      className={`site-header fixed top-[var(--vpn-notice-offset,0px)] left-0 right-0 z-50 w-full backdrop-blur-md pt-[env(safe-area-inset-top)] ${
        isSprintTheme
          ? 'border-b border-slate-800 bg-[#060A14]/85 shadow-[0_10px_30px_-28px_rgba(2,6,23,0.85)] supports-backdrop-filter:bg-[#060A14]/80'
          : 'border-b border-slate-100 bg-white/80 shadow-[0_10px_30px_-28px_rgba(2,6,23,0.45)] supports-backdrop-filter:bg-white/80'
      }`}
    >
      <div 
        className={`
          w-full mx-auto px-4 sm:px-6 lg:px-8
          xl:px-10 2xl:px-12 3xl:px-16 4xl:px-20 5xl:px-24 6xl:px-32
          h-16 2xl:h-18 3xl:h-20 4xl:h-24 5xl:h-28 6xl:h-32
          flex items-center justify-between gap-4 lg:gap-6 2xl:gap-8
        `}
      >
        <div className="flex min-w-0 flex-1 items-center gap-6 lg:gap-8 2xl:gap-12 3xl:gap-16 4xl:gap-20 5xl:gap-24 6xl:gap-28 overflow-hidden">
          <HeaderNavMobile
            variant={isSprintTheme ? 'dark' : 'light'}
            isAuthenticated={isAuthenticated}
            role={session?.user?.role}
            showPacking={showPacking}
            adminHref={adminHref}
            logoText={siteConfig.logoText}
            logoImageSrc={isSprintTheme ? '/images/sprint-power/sprint-power-hero-logo.png' : undefined}
            navLinks={siteConfig.mobileNavLinks}
            contact={siteConfig.contact}
          />
          {isSprintTheme ? (
            <Link
              href="/"
              className="relative block shrink-0 hover:opacity-90 transition-opacity"
              aria-label={`${siteConfig.title} — на главную`}
            >
              <Image
                src="/images/sprint-power/sprint-power-hero-logo.png"
                alt={siteConfig.logoText}
                width={1680}
                height={845}
                priority
                className="h-9 w-auto max-h-9 max-w-[min(13rem,42vw)] object-contain object-left sm:h-10 sm:max-h-10 sm:max-w-[min(15rem,38vw)] 2xl:h-12 2xl:max-h-12 2xl:max-w-[min(17rem,32vw)] 3xl:h-14 3xl:max-h-14 3xl:max-w-[min(20rem,28vw)]"
                sizes="(max-width: 640px) 42vw, (max-width: 1536px) 15rem, 20rem"
              />
            </Link>
          ) : (
            <Link
              href="/"
              className={`
              font-display font-semibold tracking-tighter uppercase
              text-lg 2xl:text-xl 3xl:text-2xl 4xl:text-3xl 5xl:text-4xl 6xl:text-5xl
              hover:opacity-90 transition-opacity shrink-0
              text-slate-900
            `}
              aria-label={`${siteConfig.title} — на главную`}
            >
              {siteConfig.logoText}
            </Link>
          )}
          <AdaptiveNav links={siteConfig.navLinks} variant={isSprintTheme ? 'dark' : 'light'} />
        </div>

        <div className="flex shrink-0 items-center gap-2 sm:gap-4 2xl:gap-5 3xl:gap-8 4xl:gap-10 5xl:gap-12 6xl:gap-16">
          <div className="hidden 3xl:flex flex-col items-end leading-tight mr-1 3xl:mr-4 4xl:mr-6">
            <a
              href={`tel:${contact.phone.replace(/\s|\(|\)|-/g, '')}`}
              className={`
                font-medium ${isSprintTheme ? 'text-slate-100 hover:text-slate-300' : 'text-slate-900 hover:text-slate-700'}
                text-sm 2xl:text-base 3xl:text-lg 4xl:text-xl 5xl:text-2xl 6xl:text-3xl
              `}
            >
              {contact.phone}
            </a>
            <span className="desktop-microtext-scale text-slate-400 uppercase tracking-tighter">
              Ежедневно 9:00 — 21:00
            </span>
          </div>
          <div className="hidden xl:block">
            <HeaderContactMenu
              variant={isSprintTheme ? 'dark' : 'light'}
              contact={contact}
              isAuthenticated={isAuthenticated}
            />
          </div>
          <HeaderCartButton variant={isSprintTheme ? 'dark' : 'light'} />
          {isAuthenticated ? (
            <div className="hidden xl:block">
              <HeaderProfileMenu
                variant={isSprintTheme ? 'dark' : 'light'}
                isAuthenticated={isAuthenticated}
                role={session?.user?.role}
                showPacking={showPacking}
                adminHref={adminHref}
              />
            </div>
          ) : null}
        </div>
      </div>
    </header>
    </>
  )
}
